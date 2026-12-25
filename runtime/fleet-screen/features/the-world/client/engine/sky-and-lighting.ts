import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  FogExp2,
  GLSL3,
  Group,
  HemisphereLight,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PointLight,
  Points,
  Quaternion,
  RingGeometry,
  Scene,
  ShaderMaterial,
  Sphere,
  SphereGeometry,
  SRGBColorSpace,
  type Texture,
  Vector3,
} from "three";

import {
  WORLD_CAMPFIRE_BENCH_POS,
  type WorldTimeMode,
  type WorldWeatherMode,
} from "../../shared/world-types.js";
import { BROOK_SPAN_HALF_X, brookProfile } from "./brook-geometry.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";
import {
  WORLD_AURORA_BOTTOM_RADIUS,
  WORLD_AURORA_TOP_RADIUS,
  WORLD_FOG_DENSITY_DAY,
  WORLD_FOG_DENSITY_INITIAL,
  WORLD_GOLDEN_FIREFLY_MAX_RADIUS,
  WORLD_MAX_GOLDEN_FIREFLIES,
  WORLD_METEOR_DOME_RADIUS,
  WORLD_RAINBOW_Z,
  WORLD_SKY_DOME_RADIUS,
} from "./world-scale.js";

/**
 * 넓은 초원 마을 전용 낮 · 노을 · 밤 스카이돔 + 태양/달 광역 그림자 광원(2048px PCF) + 야간 동적 PointLight 풀.
 */

/**
 * 하늘에 속한 메시(돔·무지개·유성·오로라)는 카메라를 중심에 두고 가장 먼 깊이에 그린다.
 * 월드 반경이나 카메라 위치와 관계없이 땅을 덮지 않고, 걸어서 닿거나 밖으로 나갈 수도 없다.
 */
const FAR_SKY_PROJECT_GLSL = /* glsl */ `
vec4 projectFarSky(vec3 fromCamera) {
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * fromCamera, 1.0);
  clip.z = clip.w;
  return clip;
}
`;

const SKY_VERTEX = /* glsl */ `
out vec3 vWorldDir;
${FAR_SKY_PROJECT_GLSL}
void main() {
  vWorldDir = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectFarSky(vWorldDir);
}
`;

const SKY_FRAGMENT = /* glsl */ `
in vec3 vWorldDir;
out vec4 fragColor;

uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform float uOvercast;
uniform float uNight;
uniform float uTime;

float hash31(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbmCloud(vec2 p) {
  float v = 0.0;
  float amp = 0.52;
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise2(p);
    p = mat2(1.62, 1.18, -1.18, 1.62) * p + vec2(17.1, 31.7);
    amp *= 0.48;
  }
  return v;
}

// 봉우리는 뾰족하고 안부는 둥근 산 능선(0..1). 주파수가 정수라 방위각 한 바퀴에서 이어진다.
float ridgeline(float az, vec4 freq, vec4 phase) {
  vec4 crest = 1.0 - abs(sin(az * freq * 0.5 + phase));
  return dot(crest * crest, vec4(0.50, 0.27, 0.15, 0.08));
}

// 능선 아래로 갈라져 내려오는 산줄기의 좌우 면(-1..1)
float spurShade(float az, float below, float freq, float lean) {
  float fold = az * freq + sin(az * 5.0) * 1.4 + below * lean * 6.0;
  return clamp(sin(fold) * 1.6 + sin(fold * 2.0 + below * 90.0) * 0.5, -1.0, 1.0);
}

void main() {
  vec3 dir = normalize(vWorldDir);
  vec3 sun = normalize(uSunDir);
  float h = clamp(dir.y * 0.88 + 0.12, 0.0, 1.0);
  vec3 col = mix(uSkyHorizon, uSkyTop, pow(h, mix(0.62, 0.48, uNight)));
  // 야간 지평선 경계가 어두운 남색 띠로 단절되지 않도록 부드러운 달빛 대기 미스트 블렌딩
  float horizonMist = (1.0 - smoothstep(-0.02, 0.20, dir.y)) * uNight;
  col = mix(col, uSkyHorizon * 1.12 + vec3(0.03, 0.05, 0.06), horizonMist * 0.55);
  float sunset = smoothstep(0.0, 0.38, uNight) * (1.0 - smoothstep(0.38, 0.82, uNight));

  // 해 쪽은 살구빛, 반대쪽은 연보랏빛으로 이어지는 얇은 황혼층
  float sunDot = dot(dir, sun);
  float clearSky = 1.0 - uOvercast * 0.86;
  float afterglow = sunset * (1.0 - smoothstep(0.08, 0.54, dir.y)) * clearSky;
  col = mix(col, mix(vec3(0.54, 0.32, 0.65), vec3(1.18, 0.53, 0.19), sunDot * 0.5 + 0.5), afterglow * 0.55);
  float sunlight = (1.0 - smoothstep(0.38, 0.72, uNight)) * clearSky;
  col += vec3(1.0, 0.90, 0.60) * pow(max(sunDot, 0.0), 28.0) * 0.48 * sunlight;
  col = mix(col, vec3(1.25, 1.20, 1.05), smoothstep(0.9962, 0.9968, sunDot) * sunlight);

  // 밤하늘 초승달 & 둥글게 반짝이는 별자리 (격자 사각형 아티팩트 방지)
  vec3 moonDir = normalize(vec3(-0.52, 0.66, -0.54));
  float moonDot = dot(dir, moonDir);
  if (uNight > 0.30 && dir.y > 0.02) {
    vec3 sg = floor(dir * 155.0);
    float st = hash31(sg);
    if (st > 0.9915) {
      vec3 starCenter = normalize(sg + vec3(0.5));
      float dStar = length(dir - starCenter) * 155.0;
      float starDisc = (1.0 - smoothstep(0.05, 0.36, dStar)) * clearSky;
      float tw = 0.55 + 0.45 * sin(uTime * 3.1 + st * 90.0);
      col += vec3(1.25, 1.22, 1.10) * starDisc * tw * (uNight - 0.30) * 1.55 * smoothstep(0.02, 0.22, dir.y);
    }
    col += vec3(0.50, 0.68, 1.0) * pow(max(moonDot, 0.0), 42.0) * 0.42 * uNight * clearSky;
    if (moonDot > 0.9972) {
      col = mix(col, vec3(1.30, 1.26, 1.06), smoothstep(0.9972, 0.9978, moonDot) * uNight * clearSky);
    }
  }

  // 부드러운 지브리풍 솜사탕 뭉게구름 (0 추가 draw call, 지평선 자연 페이드)
  if (dir.y > 0.04) {
    vec2 cloudUv = dir.xz / (dir.y + 0.22);
    vec2 drift = vec2(uTime * 0.011, uTime * 0.005);
    float cBase = fbmCloud(cloudUv * 0.85 + drift);
    float cDetail = fbmCloud(cloudUv * 1.95 - drift * 1.35 + vec2(4.2, 9.1));
    float density = smoothstep(0.47, 0.78, cBase * 0.76 + cDetail * 0.34 + uOvercast * 0.16);
    float horizonFade = smoothstep(0.05, 0.23, dir.y) * (1.0 - smoothstep(0.55, 0.98, dir.y));
    float cloudAlpha = density * horizonFade * mix(0.92, 0.36, uNight);

    if (cloudAlpha > 0.004) {
      // 태양 방향 샘플링으로 구름 윗면(하이라이트)과 아랫면(파스텔 그림자) 입체감 부여
      float cLit = fbmCloud((cloudUv + sun.xz * 0.16) * 0.85 + drift);
      float shade = clamp(0.55 + (cBase - cLit) * 2.4 + max(sunDot, 0.0) * 0.25, 0.0, 1.0);

      vec3 dayTop = vec3(1.00, 0.99, 0.96);
      vec3 dayUnder = vec3(0.58, 0.75, 0.94);
      vec3 setTop = vec3(1.00, 0.82, 0.58);
      vec3 setUnder = vec3(0.68, 0.44, 0.58);
      vec3 nightTop = vec3(0.32, 0.43, 0.66);
      vec3 nightUnder = vec3(0.14, 0.20, 0.36);

      vec3 cTop = mix(mix(dayTop, setTop, sunset), nightTop, smoothstep(0.45, 0.92, uNight));
      vec3 cUnder = mix(mix(dayUnder, setUnder, sunset), nightUnder, smoothstep(0.45, 0.92, uNight));
      // 비구름은 아래가 두껍고, 가장자리만 얇게 빛을 통과시킨다.
      float rim = 4.0 * density * (1.0 - density);
      vec3 cloudCol = mix(cUnder, cTop, smoothstep(0.06, 0.98, shade + rim * 0.12));
      cloudCol *= 1.0 - uOvercast * (0.46 - 0.18 * shade);
      // 태양 주변 황금 은테
      cloudCol += vec3(1.0, 0.86, 0.62) * pow(max(sunDot, 0.0), 10.0) * (0.16 + 0.38 * rim) * sunlight;
      col = mix(col, cloudCol, cloudAlpha);
    }
  }

  // 3겹 원경 산맥 실루엣 (정수 배수 방위각으로 360° 이음새 0 + 대기 원근 안개 그라데이션)
  if (dir.y > -0.06 && dir.y < 0.17) {
    float az = atan(dir.z, dir.x);

    // 동쪽(+x)은 바다다. ±35°는 산을 수평선 아래로 내려 열고, 고산이 있는 서쪽은 가장 높게 세운다.
    float seaOpen = 1.0 - smoothstep(0.61, 1.05, abs(az));
    float westRise = smoothstep(2.1, 2.8, abs(az));

    // 1겹 (최원경 알프스 설산 능선)
    float hFar = 0.052 + 0.020 * sin(az * 3.0 + 0.6) + 0.086 * ridgeline(az, vec4(5.0, 11.0, 23.0, 47.0), vec4(0.3, 1.9, 0.8, 2.4));
    hFar = mix(hFar * (1.0 + 0.26 * westRise), -0.09, seaOpen);
    float mFar = 1.0 - smoothstep(hFar - 0.0016, hFar + 0.0016, dir.y);

    // 2겹 (중원경 산줄기)
    float hMid = 0.034 + 0.016 * sin(az * 4.0 + 2.2) + 0.050 * ridgeline(az, vec4(7.0, 16.0, 31.0, 61.0), vec4(1.4, 0.2, 2.7, 1.1));
    hMid = mix(hMid, -0.09, seaOpen);
    float mMid = 1.0 - smoothstep(hMid - 0.0016, hMid + 0.0016, dir.y);

    // 3겹 (근원경 숲 언덕 능선: 둥근 언덕 위에 나무 끝이 잘게 돋는다)
    float treeTips = abs(sin(az * 170.0 + sin(az * 37.0) * 2.0)) * (0.5 + 0.5 * sin(az * 29.0 + 0.7));
    float hNear = 0.030
      + 0.013 * sin(az * 5.0 - 0.9)
      + 0.008 * cos(az * 11.0 + 1.8)
      + 0.004 * sin(az * 21.0 + 0.7)
      + 0.0028 * treeTips;
    hNear = mix(hNear, -0.09, seaOpen);
    float mNear = 1.0 - smoothstep(hNear - 0.0014, hNear + 0.0014, dir.y);

    // 능선에서 비스듬히 흘러내리는 산줄기의 해 받는 면과 그늘진 면
    float sunSide = clamp(dot(vec2(-dir.z, dir.x), sun.xz) * 2.2, -1.0, 1.0);
    float farSpur = spurShade(az, hFar - dir.y, 23.0, 9.0) * sunSide * smoothstep(0.0, 0.05, dir.y);
    float midSpur = spurShade(az, hMid - dir.y, 31.0, 13.0) * sunSide * smoothstep(0.0, 0.035, dir.y);

    vec3 farDay = mix(vec3(0.46, 0.72, 0.96), uSkyHorizon, 0.50);
    vec3 farSet = mix(vec3(0.68, 0.50, 0.64), uSkyHorizon, 0.52);
    vec3 farNight = mix(vec3(0.042, 0.068, 0.135), uSkyHorizon, 0.58);
    vec3 cFar = mix(mix(farDay, farSet, sunset), farNight, smoothstep(0.42, 0.92, uNight));
    // 최원경 봉우리 정상에 은은한 설산 햇살 림 (야간에는 완전 소거해 지평선 밝은 띠 방지)
    float ridgeSnow = smoothstep(hFar - 0.030 - 0.010 * farSpur, hFar - 0.008, dir.y) * smoothstep(0.075, 0.115, hFar);
    cFar *= 1.0 + farSpur * 0.13;
    cFar = mix(cFar, vec3(1.02, 1.03, 1.05) * (1.0 + farSpur * 0.12) * (1.0 - uOvercast * 0.26), ridgeSnow * mix(0.62, 0.30, sunset) * (1.0 - smoothstep(0.25, 0.85, uNight)));

    vec3 midDay = mix(vec3(0.26, 0.55, 0.84), uSkyHorizon, 0.34);
    vec3 midSet = mix(vec3(0.49, 0.35, 0.52), uSkyHorizon, 0.34);
    vec3 midNight = mix(vec3(0.028, 0.046, 0.095), uSkyHorizon, 0.40);
    vec3 cMid = mix(mix(midDay, midSet, sunset), midNight, smoothstep(0.42, 0.92, uNight));

    cMid *= 1.0 + midSpur * 0.12;

    vec3 nearDay = mix(vec3(0.20, 0.52, 0.58), uSkyHorizon, 0.28);
    vec3 nearSet = mix(vec3(0.42, 0.30, 0.42), uSkyHorizon, 0.28);
    vec3 nearNight = mix(vec3(0.020, 0.034, 0.070), uSkyHorizon, 0.28);
    vec3 cNear = mix(mix(nearDay, nearSet, sunset), nearNight, smoothstep(0.42, 0.92, uNight));

    // 산기슭 대기 원근 안개 그라데이션 (176m 외곽 3D 언덕의 대기 원근과 자연스럽게 이어지도록 부드럽게 블렌딩)
    float nightBlendBoost = smoothstep(0.45, 0.95, uNight) * 0.16;
    float baseMistFar = (1.0 - smoothstep(-0.01, 0.085, dir.y)) * (0.58 + nightBlendBoost);
    float baseMistMid = (1.0 - smoothstep(-0.01, 0.060, dir.y)) * (0.48 + nightBlendBoost);
    float baseMistNear = (1.0 - smoothstep(-0.02, 0.030, dir.y)) * (0.46 + nightBlendBoost * 0.60);

    // 지평선 아래에서는 산 띠를 완전히 거두어 골짜기 사이에 경계선이 남지 않게 한다.
    float ridgeFoot = smoothstep(-0.06, -0.01, dir.y);
    col = mix(col, mix(cFar, uSkyHorizon, baseMistFar), mFar * ridgeFoot);
    col = mix(col, mix(cMid, uSkyHorizon, baseMistMid), mMid * ridgeFoot);
    col = mix(col, mix(cNear, uSkyHorizon, baseMistNear), mNear * ridgeFoot);

    // 열린 수평선 위의 옅은 바다 안개와 낮은 뭉게구름
    if (seaOpen > 0.001) {
      vec3 seaCloud = mix(mix(vec3(1.00, 0.99, 0.97), vec3(1.05, 0.80, 0.60), sunset), vec3(0.20, 0.28, 0.46), smoothstep(0.42, 0.92, uNight));
      seaCloud = mix(seaCloud, uSkyHorizon, 0.30 + uOvercast * 0.40);
      float bank = fbmCloud(vec2(az * 13.0 + uTime * 0.006, dir.y * 34.0));
      float bankBand = smoothstep(0.010, 0.034, dir.y) * (1.0 - smoothstep(0.050, 0.125, dir.y));
      col = mix(col, uSkyHorizon, seaOpen * exp(-abs(dir.y) * 30.0) * 0.55);
      col = mix(col, seaCloud, seaOpen * bankBand * smoothstep(0.40, 0.66, bank) * 0.62);
    }
  }

  fragColor = vec4(col, 1.0);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const RAINBOW_VERTEX = /* glsl */ `
out vec2 vLocalPos;
${FAR_SKY_PROJECT_GLSL}
void main() {
  vLocalPos = position.xy;
  gl_Position = projectFarSky((modelMatrix * vec4(position, 1.0)).xyz);
}
`;

const RAINBOW_FRAGMENT = /* glsl */ `
in vec2 vLocalPos;
out vec4 fragColor;

uniform float uAlpha;
uniform float uTime;

vec3 rainbowSpectrum(float t) {
  // 안쪽(보라) → 바깥쪽(분홍/빨강) 7색 동화풍 파스텔 스펙트럼
  vec3 c0 = vec3(0.76, 0.60, 0.98); // 라벤더
  vec3 c1 = vec3(0.56, 0.68, 0.99); // 남색 파스텔
  vec3 c2 = vec3(0.50, 0.88, 0.99); // 하늘
  vec3 c3 = vec3(0.56, 0.94, 0.72); // 민트
  vec3 c4 = vec3(0.99, 0.95, 0.56); // 레몬
  vec3 c5 = vec3(1.00, 0.76, 0.50); // 살구
  vec3 c6 = vec3(0.99, 0.58, 0.66); // 파스텔 코랄 레드
  float x = clamp(t, 0.0, 1.0) * 6.0;
  if (x < 1.0) return mix(c0, c1, x);
  if (x < 2.0) return mix(c1, c2, x - 1.0);
  if (x < 3.0) return mix(c2, c3, x - 2.0);
  if (x < 4.0) return mix(c3, c4, x - 3.0);
  if (x < 5.0) return mix(c4, c5, x - 4.0);
  return mix(c5, c6, x - 5.0);
}

void main() {
  // 픽셀 단위 반경·호각 계산 + 메시 경계 이전 완전 0 페더링으로 에일리어싱/어두운 테두리 0
  float r = length(vLocalPos);
  float r01 = clamp((r - 42.0) / 14.0, 0.0, 1.0);
  float arc01 = clamp(atan(vLocalPos.y, vLocalPos.x) / 3.14159265, 0.0, 1.0);
  float radialFade = smoothstep(0.08, 0.30, r01) * smoothstep(0.92, 0.70, r01);
  float arcFade = smoothstep(0.06, 0.24, arc01) * smoothstep(0.94, 0.76, arc01);
  float shimmer = 0.93 + 0.07 * sin(uTime * 1.4 + arc01 * 12.0);
  float alpha = radialFade * arcFade * uAlpha * 0.48 * shimmer;
  vec3 col = rainbowSpectrum(smoothstep(0.08, 0.92, r01));
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const FIREFLY_POINTS_VERTEX = /* glsl */ `
in vec4 aSeed;   // x=phase, y=speed, z=blinkSpeed, w=driftR
in vec3 aColor;
uniform float uTime;
uniform float uFade;
out vec3 vColor;
out float vGlow;

void main() {
  float t = uTime * aSeed.y + aSeed.x;
  vec3 pos = position;
  pos.x += sin(t) * aSeed.w;
  pos.z += cos(t * 0.82 + 0.6) * aSeed.w;
  pos.y += sin(t * 1.45) * 0.42;

  float blink = 0.22 + 0.78 * pow(0.5 + 0.5 * sin(uTime * aSeed.z + aSeed.x * 2.1), 1.6);
  vGlow = blink * uFade;
  vColor = aColor;

  vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mvPos;
  float dist = max(3.0, -mvPos.z);
  gl_PointSize = clamp((155.0 / dist) * (0.65 + 0.55 * blink), 2.5, 18.0);
}
`;

const FIREFLY_POINTS_FRAGMENT = /* glsl */ `
in vec3 vColor;
in float vGlow;
out vec4 fragColor;

void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float core = pow(clamp(1.0 - r, 0.0, 1.0), 3.0);
  float halo = pow(clamp(1.0 - r, 0.0, 1.0), 1.45) * 0.62;
  float alpha = (core + halo) * vGlow;
  if (alpha < 0.006) discard;
  vec3 col = mix(vColor, vec3(1.0, 0.99, 0.86), core * 0.75);
  fragColor = vec4(col * 1.35, clamp(alpha, 0.0, 1.0));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const SKY_METEOR_VERTEX = /* glsl */ `
out vec2 vUv;
${FAR_SKY_PROJECT_GLSL}
void main() {
  vUv = uv;
  gl_Position = projectFarSky((modelMatrix * vec4(position, 1.0)).xyz);
}
`;

const SKY_METEOR_FRAGMENT = /* glsl */ `
uniform float uAlpha;
in vec2 vUv;
out vec4 fragColor;

void main() {
  // vUv.x: 0 = tail, 1 = bright leading head
  float crossDist = abs(vUv.y * 2.0 - 1.0);
  float core = pow(clamp(1.0 - crossDist, 0.0, 1.0), 2.4);
  float tail = pow(clamp(vUv.x, 0.0, 1.0), 2.2) * smoothstep(1.0, 0.92, vUv.x);
  float headGlow = exp(-pow((vUv.x - 0.94) * 14.0, 2.0)) * core;
  float a = (tail * core * 0.85 + headGlow * 1.25) * uAlpha;
  if (a < 0.004) discard;
  vec3 col = mix(vec3(0.68, 0.82, 1.0), vec3(1.0, 0.96, 0.80), smoothstep(0.35, 0.95, vUv.x));
  fragColor = vec4(col * 1.45, clamp(a, 0.0, 1.0));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const AURORA_VERTEX = /* glsl */ `
out vec2 vUv;
uniform float uTime;
${FAR_SKY_PROJECT_GLSL}
void main() {
  vUv = uv;
  vec3 pos = position;
  // 커튼 리본이 하늘에 3D로 부드럽게 굽이치도록 방위각·고도 기준 완만한 방사형 주름 변위
  float radialWave = sin(uv.x * 18.84955 + uTime * 0.18) * 24.0
                   + cos(uv.x * 31.41593 - uTime * 0.13 + uv.y * 2.2) * 14.0;
  float lenXZ = max(1.0, length(pos.xz));
  pos.xz += (pos.xz / lenXZ) * radialWave * (0.35 + 0.65 * uv.y);
  gl_Position = projectFarSky((modelMatrix * vec4(pos, 1.0)).xyz);
}
`;

const AURORA_FRAGMENT = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform float uTime;
uniform float uAlpha;

float auroraCurtain(float u, float v, float baseOffset, float heightScale, float freqA, float freqB, float speed, float seed) {
  // 구불구불 하늘을 가로지르는 커튼 하단선(다중 리본이 겹치지 않고 굽이치며 분리됨)
  float undul = sin(u * freqA + uTime * speed + seed) * 0.095
              + cos(u * freqB - uTime * (speed * 0.72) + seed * 1.7) * 0.048
              + sin(u * (freqA * 1.85) + uTime * (speed * 0.52) - seed) * 0.022;
  float dy = (v - (baseOffset + undul)) / heightScale;
  if (dy <= 0.0 || dy >= 1.0) return 0.0;

  // 선명하고 은은한 하단 커튼 테두리 + 위쪽으로 길게 흩어지는 수직 빛살 꼬리
  float lowerEdge = smoothstep(0.0, 0.085, dy);
  float upperFade = exp(-dy * 3.1) * smoothstep(1.0, 0.18, dy);
  float verticalProfile = lowerEdge * upperFade;

  // 세로 주름(커튼 플리츠) + 미세 수직 광선 필라멘트 — 단일 원형 스폿이 아닌 흐르는 리본 커튼 결
  float shearU = u + dy * 0.014 * sin(u * 14.0 + uTime * 0.14 + seed);
  float foldPhase = sin(shearU * 26.0 + uTime * 0.22 + seed) * 1.25;
  float macroFold = 0.5 + 0.5 * sin(shearU * 74.0 + foldPhase + uTime * 0.30 + seed);
  float midPleats = 0.5 + 0.5 * sin(shearU * 165.0 - foldPhase * 1.3 - uTime * 0.42 + seed * 2.1);
  float fineRays  = 0.5 + 0.5 * sin(shearU * 310.0 + uTime * 0.56 + seed * 3.3);

  float curtainFolds = mix(0.18, 1.0, pow(macroFold, 1.35))
                     * mix(0.46, 1.0, pow(midPleats, 1.25))
                     * mix(0.76, 1.0, fineRays);

  // 방위각을 따라 커튼이 부드럽게 이어졌다 옅어지는 비대칭 파동 (중앙 뭉침 방지)
  float ribbonSpan = smoothstep(0.12, 0.72, 0.5 + 0.5 * sin(u * (freqA * 0.92) - uTime * 0.08 + seed * 2.2));
  return verticalProfile * curtainFolds * mix(0.32, 1.0, ribbonSpan);
}

void main() {
  float u = vUv.x;
  float v = vUv.y;

  // 3겹 다중 오로라 커튼 리본: 산맥 능선 위 밤하늘 가시 대역에 서로 다른 고도·위상으로 흐르는 3줄기 커튼
  float c1 = auroraCurtain(u, v, 0.14, 0.50, 12.0, 23.0, 0.20, 0.5);
  float c2 = auroraCurtain(u, v, 0.27, 0.46, 16.0, 29.0, -0.17, 2.7);
  float c3 = auroraCurtain(u, v, 0.39, 0.42, 10.0, 21.0, 0.14, 5.1);

  float edgeFade = smoothstep(0.0, 0.10, u) * smoothstep(1.0, 0.90, u);
  c1 *= edgeFade;
  c2 *= edgeFade * 0.86;
  c3 *= edgeFade * 0.68;

  float total = c1 + c2 + c3;
  float alpha = total * uAlpha * 0.72;
  if (alpha < 0.004) discard;

  // 은은한 민트-에메랄드(하단 커튼 테두리) → 아쿠아 시안(중단) → 파스텔 라벤더-바이올렛(상단 너울)
  vec3 cMint     = vec3(0.24, 0.92, 0.70);
  vec3 cAqua     = vec3(0.22, 0.78, 0.94);
  vec3 cLavender = vec3(0.62, 0.40, 0.92);

  vec3 col1 = mix(cMint, cAqua, smoothstep(0.14, 0.48, v));
  col1 = mix(col1, cLavender, smoothstep(0.42, 0.78, v));

  vec3 col2 = mix(vec3(0.26, 0.86, 0.80), cLavender, smoothstep(0.26, 0.76, v));
  vec3 col3 = mix(cAqua, vec3(0.70, 0.48, 0.96), smoothstep(0.36, 0.84, v));

  vec3 col = (col1 * c1 + col2 * c2 + col3 * c3) / max(0.001, total);

  // 각 커튼의 하단 엣지에만 은은한 민트-시안 광선 리프트 부여
  float rimLift = smoothstep(0.36, 0.14, v) * c1 + smoothstep(0.48, 0.26, v) * c2 * 0.6;
  col += vec3(0.20, 0.78, 0.60) * rimLift * 0.28;

  fragColor = vec4(col * 1.14, clamp(alpha, 0.0, 0.72));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export interface WindowGroundGlowAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly width: number;
  readonly depth: number;
}

export interface RegionalAir {
  /** 낮 기준 공기 색(sRGB hex). */
  readonly color: number;
  /** 지평선·안개를 이 색으로 옮기는 비율(0..1). */
  readonly amount: number;
}

export interface SkyAndLightingRig {
  readonly group: Group;
  readonly sunDir: Vector3;
  readonly avatarWorldTint: Vector3;
  nightFactor: number;
  /** 현재 밤 가중치(`0` 한낮 .. `1` 깊은 별밤)를 반환한다. */
  getNightFactor(): number;
  /** 밤하늘 GLSL3 오로라 커튼 표시 여부를 전환한다 (기본 true, 주간 Draw Call 0). */
  setAuroraEnabled(enabled: boolean): void;
  /** 그림자 카메라·야간 가로등 풀 중심을 플레이어/주시점으로 텍셀 스냅 추적하고, 스냅 좌표가 바뀌었는지 반환한다. */
  updateShadowFocus(x: number, z: number): boolean;
  /** 셰이더/텍스처 선예열용 날씨 캔버스 텍스처 목록. */
  getPrewarmTextures(): readonly Texture[];
  /**
   * 지역의 공기 색을 정한다. 하늘 지평선과 안개가 함께 물들고, 밝기는 시간대와 날씨를 따른다.
   * 이 지점이 지역별 공기 색을 바꾸는 유일한 통로다. `null`이면 초원의 공기로 돌아간다.
   */
  setRegionalAir(air: RegionalAir | null): void;
  /** 날씨 파티클 모드(`clear` / `sakura` / `rain` / `snow`) 전환. `clear` 시 draw call 0. */
  setWeather(mode: WorldWeatherMode): void;
  /** 길드 회관 너머 하늘에 반투명 7색 파스텔 무지개 아치를 띄운다 (1 draw call). */
  triggerRainbow(durationSec?: number): void;
  update(
    dt: number,
    elapsed: number,
    timeMode: WorldTimeMode,
    playerPos: Vector3,
    commanderPositions: readonly Vector3[],
    cameraQuat?: Quaternion,
    cameraPos?: Vector3,
  ): void;
  setStreetlampAnchors(anchors: readonly Vector3[]): void;
  setWarmGlowAnchors(
    lampGroundAnchors: readonly Vector3[],
    campfireGroundAnchors: readonly Vector3[],
    windowGroundAnchors?: readonly WindowGroundGlowAnchor[],
  ): void;
  setGroundHeightSampler(sampler: (x: number, z: number) => number): void;
  dispose(): void;
}

let cachedWallHour = 12;
let cachedWallHourAt = -Infinity;

function colorLuma(c: Color): number {
  return c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function resolveTargetBlend(mode: WorldTimeMode, elapsed: number): number {
  if (mode === "day") return 0.0;
  if (mode === "sunset") return 0.5;
  if (mode === "night") return 1.0;
  if (mode === "cycle") return 0.5 - 0.5 * Math.cos(elapsed * 0.24);
  // realtime: 실제 로컬 시계(new Date) 기준으로 새벽·아침·낮·지브리 노을·별밤을 부드럽게 보간
  const nowMs = performance.now();
  if (nowMs - cachedWallHourAt > 10_000) {
    const now = new Date();
    cachedWallHour = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
    cachedWallHourAt = nowMs;
  }
  const hour = cachedWallHour;
  if (hour >= 8.5 && hour <= 16.5) return 0.0;
  if (hour > 16.5 && hour < 18.5) return smoothstep01((hour - 16.5) / 2.0) * 0.5;
  if (hour >= 18.5 && hour < 20.5) return 0.5 + smoothstep01((hour - 18.5) / 2.0) * 0.5;
  if (hour >= 5.0 && hour < 6.5) return 1.0 - smoothstep01((hour - 5.0) / 1.5) * 0.5;
  if (hour >= 6.5 && hour < 8.5) return 0.5 * (1.0 - smoothstep01((hour - 6.5) / 2.0));
  return 1.0;
}

const MAX_NIGHT_LAMP_LIGHTS = 6;
const MAX_ANTENNA_LIGHTS = 4;
const MAX_LAMP_GROUND_HALOS = 192;
const MAX_CAMPFIRE_GROUND_HALOS = 48;
const MAX_WINDOW_GROUND_HALOS = 128;
const MAX_GOLDEN_FIREFLIES = WORLD_MAX_GOLDEN_FIREFLIES;
const MAX_SKY_METEORS = 3;
const MAX_WEATHER_PARTICLES = 760;
const MAX_RAIN_RIPPLES = 48;
const WEATHER_WRAP_SPAN = 56;
const WEATHER_HEIGHT_SPAN = 28;
const SHADOW_BOUNDS = 104;
const SHADOW_MAP_SIZE = 1536;
const SHADOW_TEXEL_WORLD = (SHADOW_BOUNDS * 2) / SHADOW_MAP_SIZE;
export const SHADOW_SNAP_STEP = SHADOW_TEXEL_WORLD * 4;
const SHADOW_FOCUS_Y_STEP = 8;

export function createSkyAndLighting(scene: Scene): SkyAndLightingRig {
  const group = new Group();
  // 확장된 176m 초원 마을과 외곽 산맥 실루엣이 '은은함' 감성을 유지하면서도 뿌옇게 지워지지 않도록 안개 농도 튜닝
  const fog = new FogExp2(0xa4dbff, WORLD_FOG_DENSITY_INITIAL);
  scene.fog = fog;

  const uSkyTop = new Color(0x2b91fa);
  const uSkyHorizon = new Color(0xa4dbff);
  const sunDir = new Vector3(0.64, 0.84, 0.38).normalize();
  const avatarWorldTint = new Vector3(1.02, 1.01, 0.99);

  const skyGeo = new SphereGeometry(WORLD_SKY_DOME_RADIUS, 24, 14);
  const skyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSkyTop: { value: uSkyTop },
      uSkyHorizon: { value: uSkyHorizon },
      uOvercast: { value: 0 },
      uSunDir: { value: sunDir },
      uNight: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
  });
  const skyMesh = new Mesh(skyGeo, skyMat);
  // 불투명 지형 뒤에 그려 가려진 픽셀은 구름 노이즈 계산 전에 깊이 검사로 거른다.
  skyMesh.renderOrder = 10;
  skyMesh.frustumCulled = false;
  group.add(skyMesh);

  // 주 태양/달 그림자 광원 (±104m 절두체 · 텍셀 스냅 추적으로 176m 확장 맵 외곽 마을까지 선명한 그림자 유지)
  const dirLight = new DirectionalLight(0xfff7e4, 1.95);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  dirLight.shadow.camera.near = 2;
  dirLight.shadow.camera.far = 360;
  dirLight.shadow.camera.left = -SHADOW_BOUNDS;
  dirLight.shadow.camera.right = SHADOW_BOUNDS;
  dirLight.shadow.camera.top = SHADOW_BOUNDS;
  dirLight.shadow.camera.bottom = -SHADOW_BOUNDS;
  dirLight.shadow.bias = -0.0005;
  dirLight.shadow.normalBias = 0.032;
  group.add(dirLight);
  group.add(dirLight.target);

  // 반구형 하늘/초원 반사 환경광
  const hemiLight = new HemisphereLight(0xa4d8ff, 0x56a856, 0.92);
  group.add(hemiLight);

  // 광장 모닥불 광원 (`WORLD_CAMPFIRE_BENCH_POS.faceX/Z`) — 노을·야간에 따뜻한 호박빛 온기 확산
  const campfireLight = new PointLight(0xff8c2e, 3.2, 20.0, 1.35);
  campfireLight.position.set(WORLD_CAMPFIRE_BENCH_POS.faceX, 1.28, WORLD_CAMPFIRE_BENCH_POS.faceZ);
  group.add(campfireLight);

  // 플레이어 휴대용 랜턴 광원 (visible 토글 시 Three.js가 NUM_POINT_LIGHTS 변경으로
  // 전체 PBR 셰이더를 동기 재컴파일하므로 항상 visible=true를 유지하고 intensity=0으로 제어한다)
  const playerLantern = new PointLight(0xffe07d, 0, 9.2, 1.65);
  group.add(playerLantern);

  // 야간·노을 근접 가로등 광원 풀 (최대 6개 — 항상 visible=true 고정, 미사용 슬롯은 intensity=0)
  const lampLights = Array.from({ length: MAX_NIGHT_LAMP_LIGHTS }, () => {
    const pl = new PointLight(0xffbf58, 0, 16.0, 1.35);
    group.add(pl);
    return pl;
  });

  // 지휘관 머리 위 안테나 광원 풀 (최대 4개 — 항상 visible=true 고정, 미사용 슬롯은 intensity=0)
  const antennaLights = Array.from({ length: MAX_ANTENNA_LIGHTS }, () => {
    const pl = new PointLight(0xffe866, 0, 6.5, 1.8);
    group.add(pl);
    return pl;
  });

  // 야간·노을 황금-연두 반딧불이 (`THREE.Points` GPU 포인트 셰이더 240기, 176m 확장 초원·±172m 강가·숲 전역, 주간 visible=false)
  const ffPositions = new Float32Array(MAX_GOLDEN_FIREFLIES * 3);
  const ffSeedsAttr = new Float32Array(MAX_GOLDEN_FIREFLIES * 4);
  const ffColors = new Float32Array(MAX_GOLDEN_FIREFLIES * 3);
  const ffPalette = [0xffe066, 0xd9f99d, 0xfef08a, 0xbef264, 0xffd166] as const;
  const ffColor = new Color();
  const brookFireflyCount = 80;
  const brookSpan = BROOK_SPAN_HALF_X - 6;
  for (let i = 0; i < MAX_GOLDEN_FIREFLIES; i += 1) {
    let baseX: number;
    let baseZ: number;
    if (i < brookFireflyCount) {
      // 확장된 시냇물 강가 주변 80기 (|x| <= BROOK_SPAN_HALF_X - 6)
      const tStream = (i / (brookFireflyCount - 1)) * 2 - 1;
      baseX = tStream * brookSpan + Math.sin(i * 4.3) * 2.4;
      const bp = brookProfile(Math.max(-BROOK_SPAN_HALF_X, Math.min(BROOK_SPAN_HALF_X, baseX)));
      baseZ = bp.centerZ + ((i % 2 === 0 ? 1 : -1) * (bp.halfWidth + 1.4 + (i % 5) * 0.85));
    } else {
      // 소나무 숲 · 다중 링 외곽 마을 가장자리 160기 (반경 18..168m)
      const idx = i - brookFireflyCount;
      const goldenAng = idx * 2.3999632297;
      const rad = 18.0 + Math.sqrt((idx + 0.5) / (MAX_GOLDEN_FIREFLIES - brookFireflyCount)) * (WORLD_GOLDEN_FIREFLY_MAX_RADIUS - 18.0);
      baseX = Math.cos(goldenAng) * rad;
      baseZ = Math.sin(goldenAng) * rad;
    }
    const baseY = 0.72 + ((i * 37) % 100) * 0.026;
    ffPositions[i * 3 + 0] = baseX;
    ffPositions[i * 3 + 1] = baseY;
    ffPositions[i * 3 + 2] = baseZ;

    ffSeedsAttr[i * 4 + 0] = i * 1.73; // phase
    ffSeedsAttr[i * 4 + 1] = 0.45 + ((i * 19) % 10) * 0.06; // speed
    ffSeedsAttr[i * 4 + 2] = 1.55 + ((i * 23) % 11) * 0.22; // blinkSpeed
    ffSeedsAttr[i * 4 + 3] = 0.95 + ((i * 13) % 7) * 0.28; // driftR

    ffColor.setHex(ffPalette[i % ffPalette.length]!);
    ffColors[i * 3 + 0] = ffColor.r;
    ffColors[i * 3 + 1] = ffColor.g;
    ffColors[i * 3 + 2] = ffColor.b;
  }
  const fireflyGeo = new BufferGeometry();
  fireflyGeo.setAttribute("position", new BufferAttribute(ffPositions, 3));
  fireflyGeo.setAttribute("aSeed", new BufferAttribute(ffSeedsAttr, 4));
  fireflyGeo.setAttribute("aColor", new BufferAttribute(ffColors, 3));
  fireflyGeo.computeBoundingSphere();
  if (fireflyGeo.boundingSphere) {
    fireflyGeo.boundingSphere.radius += 3.5;
  }
  const fireflyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uFade: { value: 0 },
    },
    vertexShader: FIREFLY_POINTS_VERTEX,
    fragmentShader: FIREFLY_POINTS_FRAGMENT,
  });
  const fireflyPoints = new Points(fireflyGeo, fireflyMat);
  fireflyPoints.frustumCulled = true;
  fireflyPoints.renderOrder = 3;
  fireflyPoints.visible = false;
  group.add(fireflyPoints);

  // 배경 밤하늘 유성우 풀 (3기 풀링된 스트릭 메시, 주간·비활성 시 visible=false → Draw Call +0)
  const meteorGeo = new PlaneGeometry(46.0, 1.5);
  interface SkyMeteorSlot {
    readonly mesh: Mesh;
    readonly mat: ShaderMaterial;
    active: boolean;
    age: number;
    duration: number;
    startPos: Vector3;
    endPos: Vector3;
    dir: Vector3;
    side: Vector3;
  }
  const meteorSlots: SkyMeteorSlot[] = Array.from({ length: MAX_SKY_METEORS }, () => {
    const mat = new ShaderMaterial({
      glslVersion: GLSL3,
      transparent: true,
      depthWrite: false,
      fog: false,
      side: DoubleSide,
      blending: AdditiveBlending,
      uniforms: { uAlpha: { value: 0 } },
      vertexShader: SKY_METEOR_VERTEX,
      fragmentShader: SKY_METEOR_FRAGMENT,
    });
    const mesh = new Mesh(meteorGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 1;
    mesh.visible = false;
    group.add(mesh);
    return {
      mesh,
      mat,
      active: false,
      age: 0,
      duration: 1.4,
      startPos: new Vector3(),
      endPos: new Vector3(),
      dir: new Vector3(),
      side: new Vector3(),
    };
  });
  const meteorScratchPos = new Vector3();
  const meteorScratchBasis = new Matrix4();
  const meteorScratchNormal = new Vector3();
  let nextMeteorCooldown = 3.5;

  function spawnSkyMeteor(): void {
    const slot = meteorSlots.find((s) => !s.active);
    if (!slot) return;
    const az = Math.random() * Math.PI * 2;
    const elev = 0.44 + Math.random() * 0.42; // 25°..50° 밤하늘 고도
    const domeR = WORLD_METEOR_DOME_RADIUS;
    const cx = Math.cos(az) * Math.cos(elev) * domeR;
    const cy = Math.sin(elev) * domeR;
    const cz = Math.sin(az) * Math.cos(elev) * domeR;
    // 접선 + 하강 대각선 궤적 (길이 ~140..195m)
    const tangX = -Math.sin(az);
    const tangZ = Math.cos(az);
    const sign = Math.random() < 0.5 ? 1 : -1;
    slot.dir.set(tangX * sign * 0.84, -0.46, tangZ * sign * 0.84).normalize();
    const span = 140 + Math.random() * 55;
    slot.startPos.set(cx - slot.dir.x * span * 0.5, cy - slot.dir.y * span * 0.5, cz - slot.dir.z * span * 0.5);
    slot.endPos.set(cx + slot.dir.x * span * 0.5, cy + slot.dir.y * span * 0.5, cz + slot.dir.z * span * 0.5);
    slot.age = 0;
    slot.duration = 1.15 + Math.random() * 0.55;
    slot.active = true;
    slot.mesh.visible = true;
  }

  // 날씨 파티클 스프라이트 텍스처 (벚꽃 꽃잎 · 부드러운 결정 눈송이 · 반투명 빗줄기)
  function createSakuraPetalTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 128, 128);
      ctx.save();
      // 하트형 끝 패임(cleft)이 있는 자연스러운 벚꽃 꽃잎 실루엣 (밝은 낮 초원/돌바닥 위에서도 또렷하게)
      ctx.beginPath();
      ctx.moveTo(64, 118);
      ctx.bezierCurveTo(18, 94, 12, 42, 34, 14);
      ctx.bezierCurveTo(46, 4, 57, 12, 64, 28);
      ctx.bezierCurveTo(71, 12, 82, 4, 94, 14);
      ctx.bezierCurveTo(116, 42, 110, 94, 64, 118);
      ctx.closePath();

      const grad = ctx.createRadialGradient(64, 98, 6, 64, 58, 68);
      grad.addColorStop(0, "rgba(255, 248, 252, 0.98)");
      grad.addColorStop(0.38, "rgba(255, 200, 226, 0.98)");
      grad.addColorStop(0.78, "rgba(250, 146, 194, 0.95)");
      grad.addColorStop(0.96, "rgba(244, 118, 176, 0.65)");
      grad.addColorStop(1, "rgba(244, 118, 176, 0.0)");
      ctx.fillStyle = grad;
      ctx.fill();

      // 꽃잎 윤곽의 부드러운 로즈 림 + 중앙 잎맥 하이라이트
      ctx.strokeStyle = "rgba(235, 108, 168, 0.34)";
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.44)";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(64, 106);
      ctx.quadraticCurveTo(64, 68, 64, 38);
      ctx.stroke();
      ctx.restore();
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  function createSnowflakeTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 128, 128);
      // 1) 은은하고 반투명한 얇은 서리 광채 (큰 흰 공 느낌을 없애고 결정 실루엣 강조)
      const glow = ctx.createRadialGradient(64, 64, 2, 64, 64, 52);
      glow.addColorStop(0, "rgba(255, 255, 255, 0.72)");
      glow.addColorStop(0.28, "rgba(240, 249, 255, 0.34)");
      glow.addColorStop(0.62, "rgba(148, 190, 238, 0.21)");
      glow.addColorStop(1, "rgba(148, 190, 238, 0.0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, 128, 128);

      // 2) 중심부 섬세한 6각 반투명 눈꽃 결정 + 미세 육각 코어
      ctx.save();
      ctx.translate(64, 64);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.90)";
      ctx.lineCap = "round";
      for (let arm = 0; arm < 6; arm += 1) {
        ctx.save();
        ctx.rotate((arm * Math.PI) / 3);
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -48);
        ctx.stroke();
        ctx.lineWidth = 1.8;
        for (const [yPos, branchLen] of [[-16, 12], [-30, 13], [-40, 7]] as const) {
          ctx.beginPath();
          ctx.moveTo(0, yPos);
          ctx.lineTo(-branchLen, yPos - branchLen * 0.78);
          ctx.moveTo(0, yPos);
          ctx.lineTo(branchLen, yPos - branchLen * 0.78);
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  function createRaindropTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 32, 128);
      // 지브리풍 은은한 빗줄기: 불투명한 흰 막대 대신 얇고 반투명한 물결 실선 + 부드러운 상하 테이퍼
      const halo = ctx.createLinearGradient(0, 0, 0, 128);
      halo.addColorStop(0.0, "rgba(184, 218, 244, 0.0)");
      halo.addColorStop(0.32, "rgba(196, 226, 248, 0.18)");
      halo.addColorStop(0.76, "rgba(216, 238, 254, 0.28)");
      halo.addColorStop(1.0, "rgba(216, 238, 254, 0.0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.ellipse(16, 66, 4.8, 58, 0, 0, Math.PI * 2);
      ctx.fill();

      const grad = ctx.createLinearGradient(0, 0, 0, 128);
      grad.addColorStop(0.0, "rgba(208, 234, 254, 0.0)");
      grad.addColorStop(0.22, "rgba(220, 240, 255, 0.48)");
      grad.addColorStop(0.76, "rgba(238, 249, 255, 0.78)");
      grad.addColorStop(0.92, "rgba(246, 252, 255, 0.66)");
      grad.addColorStop(1.0, "rgba(246, 252, 255, 0.0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(16, 66, 2.4, 59, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  function createWarmGroundGlowTexture(): CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 256, 256);
      // 부드럽고 넓은 호박빛 지면 후광 (노을·밤에 초원·돌바닥 위로 따뜻하게 퍼지되 경계선은 없음)
      const grad = ctx.createRadialGradient(128, 128, 4, 128, 128, 124);
      grad.addColorStop(0.0, "rgba(255, 214, 136, 0.96)");
      grad.addColorStop(0.28, "rgba(255, 186, 92, 0.74)");
      grad.addColorStop(0.56, "rgba(248, 154, 60, 0.38)");
      grad.addColorStop(0.80, "rgba(232, 130, 44, 0.13)");
      grad.addColorStop(1.0, "rgba(220, 118, 38, 0.0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 256, 256);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  // 부드럽게 오목하게 휘어진 3D 벚꽃 꽃잎 지오메트리 (평면 판자/다면체 느낌 제거)
  function createCurvedPetalGeometry(): BufferGeometry {
    const geo = new PlaneGeometry(1, 1, 2, 2);
    const pos = geo.getAttribute("position");
    for (let i = 0; i < pos.count; i += 1) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const cupZ = (px * px * 0.28) + (py * py * 0.16) - 0.05;
      pos.setZ(i, cupZ);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  }

  const sakuraTex = createSakuraPetalTexture();
  const snowTex = createSnowflakeTexture();
  const rainTex = createRaindropTexture();
  const warmGroundGlowTex = createWarmGroundGlowTexture();

  // 노을·밤 모닥불 & 가로등 지면 호박빛 후광 풀 (맑은 낮 visible=false → Draw Call 0)
  const warmHaloGeo = new PlaneGeometry(1, 1);
  warmHaloGeo.rotateX(-Math.PI / 2);
  const campfireHaloMat = new MeshBasicMaterial({
    color: 0xffa042,
    map: warmGroundGlowTex,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const campfireHaloInst = new InstancedMesh(warmHaloGeo, campfireHaloMat, MAX_CAMPFIRE_GROUND_HALOS);
  const campfireHaloBounds = new Sphere(
    new Vector3(WORLD_CAMPFIRE_BENCH_POS.faceX, 0.4, WORLD_CAMPFIRE_BENCH_POS.faceZ),
    4.5,
  );
  campfireHaloInst.boundingSphere = campfireHaloBounds;
  campfireHaloInst.frustumCulled = true;
  campfireHaloInst.renderOrder = 2;
  campfireHaloInst.count = 0;
  campfireHaloInst.visible = false;
  group.add(campfireHaloInst);

  const lampHaloMat = new MeshBasicMaterial({
    color: 0xffbc58,
    map: warmGroundGlowTex,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const lampHaloInst = new InstancedMesh(warmHaloGeo, lampHaloMat, MAX_LAMP_GROUND_HALOS);
  const lampHaloBounds = new Sphere(new Vector3(0, 0.4, 0), 1.0);
  lampHaloInst.boundingSphere = lampHaloBounds;
  lampHaloInst.frustumCulled = true;
  lampHaloInst.renderOrder = 2;
  lampHaloInst.count = 0;
  lampHaloInst.visible = false;
  group.add(lampHaloInst);

  // 야간 길드 회관·마을 주택 창빛의 바닥 온기 번짐 (동적 PointLight 추가 없이 단일 InstancedMesh, 주간 visible=false → Draw Call 0)
  const windowHaloMat = new MeshBasicMaterial({
    color: 0xffc066,
    map: warmGroundGlowTex,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const windowHaloInst = new InstancedMesh(warmHaloGeo, windowHaloMat, MAX_WINDOW_GROUND_HALOS);
  const windowHaloBounds = new Sphere(new Vector3(0, 0.4, 0), 1.0);
  windowHaloInst.boundingSphere = windowHaloBounds;
  windowHaloInst.frustumCulled = true;
  windowHaloInst.renderOrder = 2;
  windowHaloInst.count = 0;
  windowHaloInst.visible = false;
  group.add(windowHaloInst);

  // 날씨 파티클 풀 (단일 InstancedMesh 760기 — 월드 좌표 토로이달 래핑 + 동적 바운딩 스피어 프러스텀 컬링)
  const petalWeatherGeo = createCurvedPetalGeometry();
  const billboardWeatherGeo = new PlaneGeometry(1, 1);
  const weatherMat = new MeshBasicMaterial({
    color: 0xffffff,
    map: sakuraTex,
    transparent: true,
    opacity: 0.92,
    alphaTest: 0.005,
    side: DoubleSide,
    depthWrite: false,
  });
  const weatherInstanced = new InstancedMesh(petalWeatherGeo, weatherMat, MAX_WEATHER_PARTICLES);
  weatherInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  const weatherBounds = new Sphere(new Vector3(0, 14, 0), 48);
  weatherInstanced.boundingSphere = weatherBounds;
  weatherInstanced.frustumCulled = true;
  weatherInstanced.renderOrder = 4;
  weatherInstanced.visible = false;
  group.add(weatherInstanced);

  // 비 올 때 바닥에 번지는 부드러운 동심원 빗방울 잔물결 풀 (단일 InstancedMesh 48기, 비 외 날씨 visible=false → Draw Call 0)
  const rainRippleTex = (() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 64, 64);
      // 초원·돌바닥 위에 튀지 않고 잔잔하게 스며드는 얇은 수면 파문 링
      const outer = ctx.createRadialGradient(32, 32, 19, 32, 32, 30);
      outer.addColorStop(0.0, "rgba(212, 236, 250, 0)");
      outer.addColorStop(0.46, "rgba(222, 242, 254, 0.60)");
      outer.addColorStop(0.74, "rgba(202, 232, 248, 0.26)");
      outer.addColorStop(1.0, "rgba(202, 232, 248, 0)");
      ctx.fillStyle = outer;
      ctx.fillRect(0, 0, 64, 64);
      // 충돌점 뒤로 얇게 번지는 두 번째 물결
      ctx.strokeStyle = "rgba(230, 247, 255, 0.42)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(32, 32, 15, 0.24, Math.PI * 1.68);
      ctx.stroke();
      // 중심 미세 물방울 번짐
      const inner = ctx.createRadialGradient(32, 32, 0, 32, 32, 8);
      inner.addColorStop(0.0, "rgba(236, 248, 255, 0.32)");
      inner.addColorStop(0.6, "rgba(214, 238, 252, 0.10)");
      inner.addColorStop(1.0, "rgba(214, 238, 252, 0)");
      ctx.fillStyle = inner;
      ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  })();
  const rainRippleGeo = new PlaneGeometry(0.48, 0.48);
  rainRippleGeo.rotateX(-Math.PI / 2);
  const rainRippleMat = new MeshBasicMaterial({
    color: 0xd8eefc,
    map: rainRippleTex,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
    side: DoubleSide,
  });
  const rainRippleInst = new InstancedMesh(rainRippleGeo, rainRippleMat, MAX_RAIN_RIPPLES);
  rainRippleInst.instanceMatrix.setUsage(DynamicDrawUsage);
  const rainRippleBounds = new Sphere(new Vector3(0, 0.4, 0), 24);
  rainRippleInst.boundingSphere = rainRippleBounds;
  rainRippleInst.frustumCulled = true;
  rainRippleInst.renderOrder = 2;
  rainRippleInst.visible = false;
  group.add(rainRippleInst);

  const rainRippleSeeds = Array.from({ length: MAX_RAIN_RIPPLES }, (_, i) => ({
    ox: (((i * 0.7548776662) % 1) - 0.5) * 28,
    oz: (((i * 0.5698402910) % 1) - 0.5) * 28,
    phase: (i * 0.6180339887) % 1,
    rate: 1.35 + ((i * 19) % 7) * 0.14,
  }));

  // R2 준난수 시퀀스로 균일한 3D 분포 + 다층 깊이/크기 계층 생성
  const weatherSeeds = Array.from({ length: MAX_WEATHER_PARTICLES }, (_, i) => ({
    ox: (((i * 0.7548776662) % 1) - 0.5) * WEATHER_WRAP_SPAN,
    oy: ((i * 0.5698402910) % 1) * WEATHER_HEIGHT_SPAN,
    oz: (((i * 0.438579021) % 1) - 0.5) * WEATHER_WRAP_SPAN,
    phase: i * 1.37,
    speed: 0.74 + ((i * 29) % 10) * 0.055,
    sway: 0.65 + ((i * 17) % 8) * 0.14,
    size: 0.64 + ((i * 13) % 9) * 0.085,
    layer: (i % 10) < 5 ? 0 : (i % 10) < 8 ? 1 : 2,
    spinSpeed: (i % 2 === 0 ? 1 : -1) * (0.45 + ((i * 19) % 7) * 0.14),
  }));

  const wMat4 = new Matrix4();
  const wPos = new Vector3();
  const wEuler = new Euler();
  const wQuat = new Quaternion();
  const wScale = new Vector3();
  const wColor = new Color();
  // 초기 compileAsync 시점부터 USE_INSTANCING_COLOR 매크로가 포함되도록 instanceColor 버퍼를 선할당한다.
  weatherInstanced.setColorAt(0, wColor.setHex(0xffffff));
  if (weatherInstanced.instanceColor) weatherInstanced.instanceColor.needsUpdate = true;
  const wZAxis = new Vector3(0, 0, 1);
  // 빗줄기의 긴 축을 실제 낙하 궤적에 맞추고 폭만 카메라 쪽으로 돌린다.
  const rainWindX = 1.95;
  const rainWindZ = 0.68;
  const rainLayers = [13.8, 16.4, 18.4].map((speed) => ({
    speed,
    up: new Vector3(-rainWindX, speed, -rainWindZ).normalize(),
    rotation: new Quaternion(),
  }));
  const rainView = new Vector3();
  const rainRight = new Vector3();
  const rainFront = new Vector3();
  let currentWeather: WorldWeatherMode = "clear";

  const applyWeatherPalette = (mode: WorldWeatherMode) => {
    if (mode === "clear") return;
    const sakuraCols = [0xffc4de, 0xffd7e9, 0xffeef6, 0xfdb2d5] as const;
    const rainCols = [0xcce6f8, 0xb8daf2, 0xdceefa, 0xc2e0f5] as const;
    const snowCols = [0xffffff, 0xf2f8ff, 0xe8f3ff, 0xf7fbff] as const;
    const palette = mode === "sakura" ? sakuraCols : mode === "rain" ? rainCols : snowCols;
    weatherInstanced.geometry = mode === "sakura" ? petalWeatherGeo : billboardWeatherGeo;
    // 평면 눈·비는 뒷면을 별도 패스로 그릴 필요가 없다. 굽은 꽃잎은 양면 순서를 유지한다.
    weatherMat.forceSinglePass = mode !== "sakura";
    weatherMat.map = mode === "sakura" ? sakuraTex : mode === "rain" ? rainTex : snowTex;
    weatherMat.opacity = mode === "rain" ? 0.60 : mode === "sakura" ? 0.96 : 0.78;
    for (let i = 0; i < MAX_WEATHER_PARTICLES; i += 1) {
      wColor.setHex(palette[i % palette.length]!);
      weatherInstanced.setColorAt(i, wColor);
    }
    if (weatherInstanced.instanceColor) weatherInstanced.instanceColor.needsUpdate = true;
  };

  // 북쪽 하늘의 파스텔 무지개 아치. 밝은 낮 하늘에 더하면 하얗게 타므로 일반 알파로 섞는다 (1 draw call, 비활성 시 visible=false)
  const rainbowGeo = new RingGeometry(42, 56, 64, 1, 0, Math.PI);
  const rainbowMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    fog: false,
    side: DoubleSide,
    uniforms: {
      uAlpha: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: RAINBOW_VERTEX,
    fragmentShader: RAINBOW_FRAGMENT,
  });
  const rainbowMesh = new Mesh(rainbowGeo, rainbowMat);
  rainbowMesh.position.set(0, -6.0, WORLD_RAINBOW_Z);
  rainbowMesh.scale.setScalar(2.1);
  rainbowMesh.rotation.y = 0.06;
  rainbowMesh.frustumCulled = false;
  rainbowMesh.renderOrder = 1;
  rainbowMesh.visible = false;
  group.add(rainbowMesh);

  let rainbowAge = 0;
  let rainbowDuration = 0;

  // 밤하늘 북쪽~동서 넓은 방위각 상공(반경 415..465m) 물결치는 GLSL3 다중 커튼 오로라 리본 (176m 전역 어디서나 원경 감상)
  const auroraGeo = new CylinderGeometry(WORLD_AURORA_TOP_RADIUS, WORLD_AURORA_BOTTOM_RADIUS, 156, 128, 12, true, Math.PI * 0.22, Math.PI * 1.56);
  const auroraMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    fog: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uAlpha: { value: 0 },
    },
    vertexShader: AURORA_VERTEX,
    fragmentShader: AURORA_FRAGMENT,
  });
  const auroraMesh = new Mesh(auroraGeo, auroraMat);
  auroraMesh.position.set(0, 112, 0);
  auroraMesh.frustumCulled = false;
  auroraMesh.renderOrder = 1;
  auroraMesh.visible = false;
  group.add(auroraMesh);

  let auroraEnabled = true;
  let auroraStrength = 0;

  scene.add(group);

  let shadowFocusX = 0;
  let shadowFocusZ = 0;
  let shadowFocusY = 0;
  let allLampAnchors: readonly Vector3[] = [];
  const defaultCampfireAnchor = new Vector3(WORLD_CAMPFIRE_BENCH_POS.faceX, 0.36, WORLD_CAMPFIRE_BENCH_POS.faceZ);
  let campfireGroundAnchorCount = 0;
  let lampGroundAnchorCount = 0;
  let windowGroundAnchorCount = 0;
  const windowHaloUpAxis = new Vector3(0, 1, 0);

  function uploadStaticWarmHalos(
    lampGround: readonly Vector3[],
    campfireGround: readonly Vector3[],
  ): void {
    const campfires = campfireGround.length > 0 ? campfireGround : [defaultCampfireAnchor];
    campfireGroundAnchorCount = Math.min(campfires.length, MAX_CAMPFIRE_GROUND_HALOS);
    updateAnchorBoundingSphere(campfires, MAX_CAMPFIRE_GROUND_HALOS, 4.2, campfireHaloBounds);
    wQuat.identity();
    for (let i = 0; i < campfireGroundAnchorCount; i += 1) {
      const ca = campfires[i]!;
      const diam = i === 0 ? 6.2 : 4.4;
      wPos.set(ca.x, ca.y + 0.072, ca.z);
      wScale.set(diam, 1, diam);
      wMat4.compose(wPos, wQuat, wScale);
      campfireHaloInst.setMatrixAt(i, wMat4);
    }
    campfireHaloInst.count = campfireGroundAnchorCount;
    if (campfireGroundAnchorCount > 0) {
      campfireHaloInst.instanceMatrix.needsUpdate = true;
    }

    lampGroundAnchorCount = Math.min(lampGround.length, MAX_LAMP_GROUND_HALOS);
    updateAnchorBoundingSphere(lampGround, MAX_LAMP_GROUND_HALOS, 3.6, lampHaloBounds);
    for (let i = 0; i < lampGroundAnchorCount; i += 1) {
      const la = lampGround[i]!;
      wPos.set(la.x, la.y + 0.068, la.z);
      wScale.set(5.4, 1, 5.4);
      wMat4.compose(wPos, wQuat, wScale);
      lampHaloInst.setMatrixAt(i, wMat4);
    }
    lampHaloInst.count = lampGroundAnchorCount;
    if (lampGroundAnchorCount > 0) {
      lampHaloInst.instanceMatrix.needsUpdate = true;
    }
  }
  uploadStaticWarmHalos([], []);

  function updateAnchorBoundingSphere(
    anchors: readonly { readonly x: number; readonly y: number; readonly z: number }[],
    maxCount: number,
    padRadius: number,
    out: Sphere,
  ): void {
    const count = Math.min(anchors.length, maxCount);
    if (count === 0) {
      out.center.set(0, 0, 0);
      out.radius = 0.01;
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < count; i += 1) {
      const a = anchors[i]!;
      if (a.x < minX) minX = a.x;
      if (a.x > maxX) maxX = a.x;
      if (a.y < minY) minY = a.y;
      if (a.y > maxY) maxY = a.y;
      if (a.z < minZ) minZ = a.z;
      if (a.z > maxZ) maxZ = a.z;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    out.center.set(cx, cy, cz);
    let maxDistSq = 0;
    for (let i = 0; i < count; i += 1) {
      const a = anchors[i]!;
      const dx = a.x - cx;
      const dy = a.y - cy;
      const dz = a.z - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxDistSq) maxDistSq = d2;
    }
    out.radius = Math.sqrt(maxDistSq) + padRadius;
  }
  let sampleGroundHeight: (x: number, z: number) => number = () => 0.36;
  let lampsDirty = true;
  let lastLampSelectX = Number.NaN;
  let lastLampSelectZ = Number.NaN;
  const activeLampCount = { value: 0 };
  const topLampIdx = new Int32Array(MAX_NIGHT_LAMP_LIGHTS);
  const topLampDist2 = new Float64Array(MAX_NIGHT_LAMP_LIGHTS);

  function selectNearestLamps(cx: number, cz: number): void {
    const n = allLampAnchors.length;
    const k = Math.min(n, MAX_NIGHT_LAMP_LIGHTS);
    topLampDist2.fill(Infinity);
    topLampIdx.fill(-1);

    for (let i = 0; i < n; i += 1) {
      const a = allLampAnchors[i]!;
      const dx = a.x - cx;
      const dz = a.z - cz;
      const d2 = dx * dx + dz * dz;
      // 최대값 슬롯과 비교해 상위 k개 유지 (할당 0)
      if (d2 >= topLampDist2[k - 1]!) continue;
      let pos = k - 1;
      while (pos > 0 && d2 < topLampDist2[pos - 1]!) {
        topLampDist2[pos] = topLampDist2[pos - 1]!;
        topLampIdx[pos] = topLampIdx[pos - 1]!;
        pos -= 1;
      }
      topLampDist2[pos] = d2;
      topLampIdx[pos] = i;
    }

    activeLampCount.value = k;
    for (let i = 0; i < MAX_NIGHT_LAMP_LIGHTS; i += 1) {
      const pl = lampLights[i]!;
      const idx = i < k ? topLampIdx[i]! : -1;
      const anchor = idx >= 0 ? allLampAnchors[idx] : undefined;
      if (anchor) {
        pl.position.set(anchor.x, anchor.y + 1.85, anchor.z);
      } else {
        pl.position.set(0, -50, 0);
      }
    }
    lastLampSelectX = cx;
    lastLampSelectZ = cz;
    lampsDirty = false;
  }

  let blend = 0.0;
  let airMix = 0.0;
  let airTargetMix = 0.0;
  const airColor = new Color(0xffffff);
  const airTargetColor = new Color(0xffffff);
  const airTint = new Color();
  let rainMix = 0.0;
  let snowMix = 0.0;
  let sakuraMix = 0.0;
  const cDayTop = new Color(0x2b91fa);
  const cSunsetTop = new Color(0x47307a);
  const cNightTop = new Color(0x0a1532);

  // 붉은 성분이 높으면 ACES 톤매핑에서 지평선과 안개가 베이지 회색으로 빠진다.
  const cDayHor = new Color(0xa4dbff);
  const cSunsetHor = new Color(0xfd9460);
  const cNightHor = new Color(0x1a2d4f);

  const cRainTop = new Color(0x52739c);
  const cRainHor = new Color(0x9fb8d1);
  const cRainSun = new Color(0xcbdcf0);
  const cSnowTop = new Color(0x76a4d6);
  const cSnowHor = new Color(0xdceeff);
  const cSnowSun = new Color(0xeef6ff);
  const cSnowDayGndAmb = new Color(0x9bb6c9);
  const cSnowNightGndAmb = new Color(0x284062);
  const cSnowNightSkyAmb = new Color(0x48669b);
  const snowBounce = new Color();
  const cSakuraHor = new Color(0xffe9f3);
  const cSakuraSun = new Color(0xfff1f0);

  const cDaySun = new Color(0xfff7e4);
  const cSunsetSun = new Color(0xff8e4f);
  const cNightMoon = new Color(0x6486cc);

  const cDaySkyAmb = new Color(0xb4deff);
  const cSunsetSkyAmb = new Color(0xad92bf);
  const cNightSkyAmb = new Color(0x354c7c);

  const cDayGndAmb = new Color(0x84ab70);
  const cSunsetGndAmb = new Color(0x594246);
  const cNightGndAmb = new Color(0x232642);

  const vDayDir = sunDir.clone();
  const vSunsetDir = new Vector3(0.84, 0.28, 0.36).normalize();
  const vNightDir = new Vector3(-0.52, 0.66, -0.54).normalize();
  const vRainAvatarTint = new Vector3(0.90, 0.94, 1.02);

  const rig: SkyAndLightingRig = {
    group,
    sunDir,
    avatarWorldTint,
    nightFactor: 0,
    getNightFactor() {
      return rig.nightFactor;
    },
    setAuroraEnabled(enabled) {
      auroraEnabled = enabled;
    },
    setRegionalAir(air) {
      airTargetMix = air ? Math.max(0, Math.min(1, air.amount)) : 0;
      if (air) airTargetColor.setHex(air.color);
    },
    updateShadowFocus(x, z) {
      const nextX = Math.round(x / SHADOW_SNAP_STEP) * SHADOW_SNAP_STEP;
      const nextZ = Math.round(z / SHADOW_SNAP_STEP) * SHADOW_SNAP_STEP;
      if (nextX === shadowFocusX && nextZ === shadowFocusZ) return false;
      shadowFocusX = nextX;
      shadowFocusZ = nextZ;
      // 고산처럼 지면이 높은 곳에서도 그림자 상자가 발밑을 감싼다. 초원 높이에서는 0에 머문다.
      shadowFocusY = Math.round(sampleGroundHeight(nextX, nextZ) / SHADOW_FOCUS_Y_STEP) * SHADOW_FOCUS_Y_STEP;
      return true;
    },
    setStreetlampAnchors(anchors) {
      allLampAnchors = anchors;
      lampsDirty = true;
    },
    setWarmGlowAnchors(lampGround, campfireGround, windowGround = []) {
      uploadStaticWarmHalos(lampGround, campfireGround);

      windowGroundAnchorCount = Math.min(windowGround.length, MAX_WINDOW_GROUND_HALOS);
      updateAnchorBoundingSphere(windowGround, MAX_WINDOW_GROUND_HALOS, 3.2, windowHaloBounds);
      for (let i = 0; i < windowGroundAnchorCount; i += 1) {
        const wa = windowGround[i]!;
        wPos.set(wa.x, wa.y + 0.064, wa.z);
        wQuat.setFromAxisAngle(windowHaloUpAxis, wa.yaw);
        wScale.set(wa.width, 1, wa.depth);
        wMat4.compose(wPos, wQuat, wScale);
        windowHaloInst.setMatrixAt(i, wMat4);
      }
      windowHaloInst.count = windowGroundAnchorCount;
      if (windowGroundAnchorCount > 0) {
        windowHaloInst.instanceMatrix.needsUpdate = true;
      }
    },
    setGroundHeightSampler(sampler) {
      sampleGroundHeight = sampler;
    },
    getPrewarmTextures() {
      return [sakuraTex, snowTex, rainTex, rainRippleTex, warmGroundGlowTex];
    },
    setWeather(mode) {
      const prev = currentWeather;
      currentWeather = mode;
      weatherInstanced.visible = mode !== "clear";
      if (mode !== "clear") {
        applyWeatherPalette(mode);
      } else if (prev === "rain") {
        // 비가 맑게 개면 하늘에 깜짝 파스텔 무지개 선물!
        rainbowAge = 0;
        rainbowDuration = 18;
      }
    },
    triggerRainbow(durationSec = 16) {
      rainbowAge = 0;
      rainbowDuration = Math.max(4, durationSec);
    },
    update(dt, elapsed, timeMode, playerPos, commanderPositions, cameraQuat, cameraPos) {
      const target = resolveTargetBlend(timeMode, elapsed);
      blend += (target - blend) * Math.min(1, dt * 3.0);

      let night = 0;
      if (blend <= 0.5) {
        const k = blend * 2;
        uSkyTop.copy(cDayTop).lerp(cSunsetTop, k);
        uSkyHorizon.copy(cDayHor).lerp(cSunsetHor, k);
        dirLight.color.copy(cDaySun).lerp(cSunsetSun, k);
        dirLight.intensity = 1.95 - k * 0.50;
        hemiLight.color.copy(cDaySkyAmb).lerp(cSunsetSkyAmb, k);
        hemiLight.groundColor.copy(cDayGndAmb).lerp(cSunsetGndAmb, k);
        hemiLight.intensity = 0.92 - k * 0.14;
        sunDir.copy(vDayDir).lerp(vSunsetDir, k).normalize();
        avatarWorldTint.set(1.01, 1.00 - k * 0.08, 0.98 - k * 0.12);
        night = k * 0.38;
      } else {
        const k = (blend - 0.5) * 2;
        uSkyTop.copy(cSunsetTop).lerp(cNightTop, k);
        uSkyHorizon.copy(cSunsetHor).lerp(cNightHor, k);
        dirLight.color.copy(cSunsetSun).lerp(cNightMoon, k);
        dirLight.intensity = 1.45 - k * 0.88;
        hemiLight.color.copy(cSunsetSkyAmb).lerp(cNightSkyAmb, k);
        hemiLight.groundColor.copy(cSunsetGndAmb).lerp(cNightGndAmb, k);
        hemiLight.intensity = 0.78 - k * 0.34;
        sunDir.copy(vSunsetDir).lerp(vNightDir, k).normalize();
        avatarWorldTint.set(1.01 - k * 0.23, 0.92 - k * 0.11, 0.86 + k * 0.12);
        night = 0.38 + k * 0.62;
      }

      rig.nightFactor = night;
      // 날씨별 분위기 조명·하늘·안개 부드러운 보간 (비: 차분한 비구름, 눈: 겨울 파스텔, 벚꽃: 봄빛 틴트)
      const wLerp = Math.min(1, dt * 2.4);
      rainMix += ((currentWeather === "rain" ? 1 : 0) - rainMix) * wLerp;
      snowMix += ((currentWeather === "snow" ? 1 : 0) - snowMix) * wLerp;
      sakuraMix += ((currentWeather === "sakura" ? 1 : 0) - sakuraMix) * wLerp;

      const dayWeight = 1.0 - night * 0.65;
      if (rainMix > 0.004) {
        uSkyTop.lerp(cRainTop, rainMix * 0.78 * dayWeight);
        uSkyHorizon.lerp(cRainHor, rainMix * 0.72 * dayWeight);
        dirLight.color.lerp(cRainSun, rainMix * 0.45);
        dirLight.intensity *= 1.0 - rainMix * 0.30;
        hemiLight.intensity *= 1.0 - rainMix * 0.14;
        avatarWorldTint.lerp(vRainAvatarTint, rainMix * 0.25);
      }
      if (snowMix > 0.004) {
        uSkyTop.lerp(cSnowTop, snowMix * 0.36 * dayWeight);
        uSkyHorizon.lerp(cSnowHor, snowMix * 0.42 * dayWeight);
        dirLight.color.lerp(cSnowSun, snowMix * 0.32);
        dirLight.intensity *= 1.0 - snowMix * 0.10 * dayWeight;
        // 설원 지면의 은은한 반사광(낮: 차가운 설원 반사, 밤: 부드러운 달빛 설경 반사 — 맑음/노을/비 snowMix=0 불변)
        const nightSnowW = smoothstep01((night - 0.36) / 0.58);
        hemiLight.groundColor.lerp(
          snowBounce.copy(cSnowDayGndAmb).lerp(cSnowNightGndAmb, nightSnowW),
          snowMix * (0.58 + nightSnowW * 0.16),
        );
        if (nightSnowW > 0.005) {
          hemiLight.color.lerp(cSnowNightSkyAmb, snowMix * nightSnowW * 0.42);
        }
        hemiLight.intensity *= 1.0 + snowMix * (0.08 + nightSnowW * 0.12);
      }
      if (sakuraMix > 0.004) {
        uSkyHorizon.lerp(cSakuraHor, sakuraMix * 0.24 * dayWeight);
        dirLight.color.lerp(cSakuraSun, sakuraMix * 0.22);
      }

      dirLight.target.position.set(shadowFocusX, shadowFocusY, shadowFocusZ);
      dirLight.target.updateMatrixWorld();
      dirLight.position.set(
        shadowFocusX + sunDir.x * 135,
        shadowFocusY + sunDir.y * 135,
        shadowFocusZ + sunDir.z * 135,
      );
      const airLerp = Math.min(1, dt * 1.2);
      if (airMix < 0.004) airColor.copy(airTargetColor);
      else airColor.lerp(airTargetColor, airLerp);
      airMix += (airTargetMix - airMix) * airLerp;
      if (airMix > 0.004) {
        // 색상만 옮기고 밝기는 현재 지평선을 따라 밤에 안개가 떠 보이지 않게 한다.
        airTint.copy(airColor).multiplyScalar(colorLuma(uSkyHorizon) / Math.max(0.01, colorLuma(airColor)));
        uSkyHorizon.lerp(airTint, airMix);
      }
      fog.color.copy(uSkyHorizon);
      // 176m 외곽 마을·산맥 실루엣이 은은한 대기 원근감을 유지하면서도 선명히 읽히도록 안개 농도 조율
      // 비가 와도 이웃 지역 랜드마크(370~520m)의 윤곽은 남는 농도까지만 올린다.
      const sunsetBoost = Math.max(0, 1 - Math.abs(night - 0.38) * 2.5) * 0.00028;
      fog.density = WORLD_FOG_DENSITY_DAY - night * 0.00032 + sunsetBoost + rainMix * 0.0011 + snowMix * 0.00085;
      skyMat.uniforms["uNight"]!.value = night;
      skyMat.uniforms["uOvercast"]!.value = rainMix + snowMix * 0.48;
      skyMat.uniforms["uTime"]!.value = elapsed;

      const twilightWarmth = smoothstep01((night - 0.10) / 0.32);
      const deepNightWarmth = Math.max(0, (night - 0.38) / 0.62);
      const lampStrength = Math.max(
        twilightWarmth * 0.88 + deepNightWarmth * 0.12,
        rainMix * 0.34 + snowMix * 0.28,
      );
      const fireFlicker = Math.sin(elapsed * 7.4) * 0.38 + Math.cos(elapsed * 12.1) * 0.20;
      campfireLight.intensity = (2.0 + lampStrength * 7.4) + fireFlicker;

      const nightLightsActive = lampStrength > 0.02;
      if (nightLightsActive) {
        playerLantern.position.set(playerPos.x, playerPos.y + 1.15, playerPos.z);
        playerLantern.intensity = lampStrength * 1.95;

        const focusX = shadowFocusX || playerPos.x;
        const focusZ = shadowFocusZ || playerPos.z;
        if (
          lampsDirty
          || Number.isNaN(lastLampSelectX)
          || Math.hypot(focusX - lastLampSelectX, focusZ - lastLampSelectZ) > 2.0
        ) {
          selectNearestLamps(focusX, focusZ);
        }
        for (let i = 0; i < MAX_NIGHT_LAMP_LIGHTS; i += 1) {
          const pl = lampLights[i]!;
          const active = i < activeLampCount.value && pl.position.y > -10;
          const lampShimmer = 1.0 + Math.sin(elapsed * 4.2 + i * 2.1) * 0.048 + Math.cos(elapsed * 6.8 + i * 1.3) * 0.026;
          pl.intensity = active ? lampStrength * (i < 3 ? 5.6 : 4.4) * lampShimmer : 0;
        }
      } else {
        playerLantern.intensity = 0;
        for (let i = 0; i < MAX_NIGHT_LAMP_LIGHTS; i += 1) {
          lampLights[i]!.intensity = 0;
        }
      }

      // 노을·밤 모닥불 & 가로등 아래 따뜻한 호박빛 지면 후광 (정적 매트릭스 1회 업로드 + 부드러운 opacity 맥동)
      const showWarmHalos = lampStrength > 0.03;
      const campfireHaloCount = showWarmHalos ? campfireGroundAnchorCount : 0;
      campfireHaloInst.visible = campfireHaloCount > 0;
      campfireHaloInst.count = campfireHaloCount;
      if (campfireHaloCount > 0) {
        campfireHaloMat.opacity = Math.min(
          0.62,
          lampStrength * (0.60 + Math.sin(elapsed * 7.4) * 0.032 + Math.cos(elapsed * 10.9) * 0.016),
        );
      }

      const lampHaloCount = showWarmHalos ? lampGroundAnchorCount : 0;
      lampHaloInst.visible = lampHaloCount > 0;
      lampHaloInst.count = lampHaloCount;
      if (lampHaloCount > 0) {
        lampHaloMat.opacity = Math.min(
          0.52,
          lampStrength * (0.50 + Math.sin(elapsed * 4.2) * 0.022 + Math.cos(elapsed * 6.2) * 0.012),
        );
      }

      // 야간 길드 회관·마을 주택 창빛 바닥 온기 글로우 (nightFactor 연동 저알파 · 낮 완전 비노출)
      const windowGlowStrength = smoothstep01((night - 0.14) / 0.68);
      const showWindowHalos = windowGlowStrength > 0.02 && windowGroundAnchorCount > 0;
      windowHaloInst.visible = showWindowHalos;
      if (showWindowHalos) {
        windowHaloMat.opacity = Math.min(0.38, windowGlowStrength * (0.36 + Math.sin(elapsed * 2.4) * 0.012));
      } else {
        windowHaloMat.opacity = 0;
      }

      for (let i = 0; i < MAX_ANTENNA_LIGHTS; i += 1) {
        const pl = antennaLights[i]!;
        const cp = commanderPositions[i];
        if (cp && lampStrength > 0.05) {
          pl.position.set(cp.x, cp.y + 1.45, cp.z);
          pl.intensity = lampStrength * 1.85;
        } else {
          pl.intensity = 0;
        }
      }

      // 야간·노을 황금-연두 반딧불이 (`THREE.Points` GPU 셰이더 96기, 주간 visible=false로 CPU/GPU 비용 0)
      const fireflyFade = Math.max(0, Math.min(1, (night - 0.28) / 0.36));
      fireflyPoints.visible = fireflyFade > 0.01;
      if (fireflyPoints.visible) {
        fireflyMat.uniforms["uTime"]!.value = elapsed;
        fireflyMat.uniforms["uFade"]!.value = fireflyFade;
      }

      // 밤하늘 오로라 커튼 갱신 (night > 0.35 && auroraEnabled, 주간·비활성 시 visible=false → Draw Call +0)
      const targetAurora = auroraEnabled && night > 0.35
        ? smoothstep01((night - 0.35) / 0.38)
        : 0;
      auroraStrength += (targetAurora - auroraStrength) * Math.min(1, dt * 2.4);
      auroraMesh.visible = auroraStrength > 0.008;
      if (auroraMesh.visible) {
        auroraMat.uniforms["uTime"]!.value = elapsed;
        auroraMat.uniforms["uAlpha"]!.value = auroraStrength;
      }

      // 배경 밤하늘 유성우 (밤 시간대 10~18초 간격, 3기 풀링 0-GC)
      if (night > 0.35) {
        nextMeteorCooldown -= dt;
        if (nextMeteorCooldown <= 0) {
          spawnSkyMeteor();
          nextMeteorCooldown = 10.0 + Math.random() * 8.0;
        }
      }
      for (let i = 0; i < meteorSlots.length; i += 1) {
        const slot = meteorSlots[i]!;
        if (!slot.active) continue;
        slot.age += dt;
        const p = slot.age / slot.duration;
        if (p >= 1 || night <= 0.25) {
          slot.active = false;
          slot.mesh.visible = false;
          slot.mat.uniforms["uAlpha"]!.value = 0;
          continue;
        }
        meteorScratchPos.lerpVectors(slot.startPos, slot.endPos, p);
        slot.mesh.position.copy(meteorScratchPos);
        // X축 = 유성 진행 방향, Z축 = 원점(지상 관측자)을 향하는 법선
        meteorScratchNormal.copy(meteorScratchPos).negate().normalize();
        slot.side.crossVectors(meteorScratchNormal, slot.dir).normalize();
        meteorScratchNormal.crossVectors(slot.dir, slot.side).normalize();
        meteorScratchBasis.makeBasis(slot.dir, slot.side, meteorScratchNormal);
        slot.mesh.quaternion.setFromRotationMatrix(meteorScratchBasis);
        const env = Math.sin(p * Math.PI);
        slot.mat.uniforms["uAlpha"]!.value = env * Math.min(1, (night - 0.25) / 0.45);
      }

      // 날씨 파티클 갱신 (단일 InstancedMesh 760기 — XYZ 3축 월드 좌표 토로이달 래핑으로 이동·고공 비행 중에도 하늘 위에서 자연스럽게 낙하)
      if (currentWeather !== "clear") {
        weatherInstanced.visible = true;
        const wrapSpan = currentWeather === "rain" ? 26 : WEATHER_WRAP_SPAN;
        const heightSpan = currentWeather === "rain" ? 16 : WEATHER_HEIGHT_SPAN;
        const cx = playerPos.x;
        const cz = playerPos.z;
        const camX = cameraPos ? cameraPos.x : cx;
        const camY = cameraPos ? cameraPos.y : playerPos.y + 4;
        const camZ = cameraPos ? cameraPos.z : cz + 12;
        // 지상에서는 [0.25, heightSpan + 0.25] 구간을 유지하고, 고공 비행 시에는 플레이어/카메라보다 훨씬 위 하늘까지 자연스럽게 확장
        const cy = Math.max(heightSpan * 0.5 + 0.25, Math.max(playerPos.y, camY) + 3.0);
        weatherBounds.center.set(cx, cy, cz);
        weatherBounds.radius = Math.hypot(wrapSpan * 0.5, heightSpan * 0.5, wrapSpan * 0.5) + 2.5;

        if (currentWeather === "snow" && cameraQuat) {
          // 카메라 직교 기저를 루프 밖에서 1회 계산하고 760개 눈송이 행렬을 instanceMatrix 배열에 직접 기록
          wMat4.makeRotationFromQuaternion(cameraQuat);
          const ce = wMat4.elements;
          const rx = ce[0]!;
          const ry = ce[1]!;
          const rz = ce[2]!;
          const ux = ce[4]!;
          const uy = ce[5]!;
          const uz = ce[6]!;
          const fx = ce[8]!;
          const fy = ce[9]!;
          const fz = ce[10]!;
          const arr = weatherInstanced.instanceMatrix.array as Float32Array;
          const invWrapSpan = 1 / wrapSpan;
          const invHeightSpan = 1 / heightSpan;

          for (let i = 0; i < MAX_WEATHER_PARTICLES; i += 1) {
            const s = weatherSeeds[i]!;
            const snowFall = s.layer === 0 ? 1.28 : s.layer === 1 ? 1.56 : 1.78;
            const fall = elapsed * snowFall * s.speed;
            const worldY = s.oy - fall;
            const wy = worldY - Math.round((worldY - cy) * invHeightSpan) * heightSpan;
            const worldX = s.ox + elapsed * 0.34 * s.speed + Math.sin(elapsed * 0.82 + s.phase) * (s.sway * 1.15);
            const worldZ = s.oz + elapsed * 0.16 * s.speed + Math.cos(elapsed * 0.72 + s.phase * 1.3) * (s.sway * 1.15);
            const wx = worldX - Math.round((worldX - cx) * invWrapSpan) * wrapSpan;
            const wz = worldZ - Math.round((worldZ - cz) * invWrapSpan) * wrapSpan;

            const baseFlake = s.layer === 0 ? 0.100 : s.layer === 1 ? 0.148 : 0.195;
            let flakeSc = baseFlake * s.size;
            let sz = 1;
            const dCamX = wx - camX;
            const dCamY = wy - camY;
            const dCamZ = wz - camZ;
            const camDistSq = dCamX * dCamX + dCamY * dCamY + dCamZ * dCamZ;
            if (camDistSq < 11.56) {
              const nearFade = smoothstep01((Math.sqrt(camDistSq) - 1.8) / 1.6);
              flakeSc *= nearFade;
              sz = nearFade;
            }

            const spin = elapsed * s.spinSpeed + s.phase;
            const c = Math.cos(spin) * flakeSc;
            const sn = Math.sin(spin) * flakeSc;
            const o = i * 16;
            arr[o] = c * rx + sn * ux;
            arr[o + 1] = c * ry + sn * uy;
            arr[o + 2] = c * rz + sn * uz;
            arr[o + 3] = 0;
            arr[o + 4] = -sn * rx + c * ux;
            arr[o + 5] = -sn * ry + c * uy;
            arr[o + 6] = -sn * rz + c * uz;
            arr[o + 7] = 0;
            arr[o + 8] = fx * sz;
            arr[o + 9] = fy * sz;
            arr[o + 10] = fz * sz;
            arr[o + 11] = 0;
            arr[o + 12] = wx;
            arr[o + 13] = wy;
            arr[o + 14] = wz;
            arr[o + 15] = 1;
          }
        } else {
          if (currentWeather === "rain") {
            rainView.set(0, 0, 1);
            if (cameraQuat) rainView.applyQuaternion(cameraQuat);
            for (const layer of rainLayers) {
              rainRight.crossVectors(layer.up, rainView);
              if (rainRight.lengthSq() < 0.0001) rainRight.crossVectors(layer.up, wZAxis);
              rainRight.normalize();
              rainFront.crossVectors(rainRight, layer.up);
              layer.rotation.setFromRotationMatrix(wMat4.makeBasis(rainRight, layer.up, rainFront));
            }
          }

          for (let i = 0; i < MAX_WEATHER_PARTICLES; i += 1) {
            const s = weatherSeeds[i]!;
            let wx: number;
            let wy: number;
            let wz: number;
            if (currentWeather === "rain") {
              const layer = rainLayers[s.layer]!;
              const fall = elapsed * layer.speed * s.speed;
              const worldY = s.oy - fall;
              wy = worldY - Math.round((worldY - cy) / heightSpan) * heightSpan;
              const worldX = s.ox * 0.65 + elapsed * rainWindX * s.speed;
              const worldZ = s.oz * 0.65 + elapsed * rainWindZ * s.speed;
              wx = worldX - Math.round((worldX - cx) / wrapSpan) * wrapSpan;
              wz = worldZ - Math.round((worldZ - cz) / wrapSpan) * wrapSpan;
              wQuat.copy(layer.rotation);
              const dropW = s.layer === 0 ? 0.026 : s.layer === 1 ? 0.038 : 0.052;
              const dropH = s.layer === 0 ? 0.58 : s.layer === 1 ? 0.87 : 1.18;
              wScale.set(dropW * s.size, dropH * s.size, 1);
            } else if (currentWeather === "sakura") {
              const fall = elapsed * 1.15 * s.speed;
              const worldY = s.oy - fall;
              wy = worldY - Math.round((worldY - cy) / heightSpan) * heightSpan;
              const worldX = s.ox + elapsed * 1.05 * s.speed + Math.sin(elapsed * 1.45 + s.phase) * s.sway;
              const worldZ = s.oz + elapsed * 0.48 * s.speed + Math.cos(elapsed * 1.18 + s.phase) * s.sway;
              wx = worldX - Math.round((worldX - cx) / wrapSpan) * wrapSpan;
              wz = worldZ - Math.round((worldZ - cz) / wrapSpan) * wrapSpan;
              wEuler.set(
                Math.sin(elapsed * 1.7 * s.speed + s.phase) * 0.85 + 0.65,
                elapsed * 1.15 * s.spinSpeed + s.phase,
                Math.cos(elapsed * 2.0 + s.phase) * 0.72,
              );
              wQuat.setFromEuler(wEuler);
              const petalSc = 0.27 * s.size;
              wScale.set(petalSc, petalSc * 1.08, petalSc);
            } else {
              // snow fallback (cameraQuat 미전달 시)
              const snowFall = s.layer === 0 ? 1.28 : s.layer === 1 ? 1.56 : 1.78;
              const fall = elapsed * snowFall * s.speed;
              const worldY = s.oy - fall;
              wy = worldY - Math.round((worldY - cy) / heightSpan) * heightSpan;
              const worldX = s.ox + elapsed * 0.34 * s.speed + Math.sin(elapsed * 0.82 + s.phase) * (s.sway * 1.15);
              const worldZ = s.oz + elapsed * 0.16 * s.speed + Math.cos(elapsed * 0.72 + s.phase * 1.3) * (s.sway * 1.15);
              wx = worldX - Math.round((worldX - cx) / wrapSpan) * wrapSpan;
              wz = worldZ - Math.round((worldZ - cz) / wrapSpan) * wrapSpan;
              wEuler.set(0, elapsed * 0.6 + s.phase, elapsed * s.spinSpeed);
              wQuat.setFromEuler(wEuler);
              const baseFlake = s.layer === 0 ? 0.100 : s.layer === 1 ? 0.148 : 0.195;
              const flakeSc = baseFlake * s.size;
              wScale.set(flakeSc, flakeSc, 1);
            }
            // 카메라 렌즈 직전을 스치는 입자는 부드럽게 축소·페이드해 시야 가림 방지 (비는 더 넓은 근거리 보호 구간 적용)
            const dCamX = wx - camX;
            const dCamY = wy - camY;
            const dCamZ = wz - camZ;
            const camDistSq = dCamX * dCamX + dCamY * dCamY + dCamZ * dCamZ;
            const nearCutSq = currentWeather === "rain" ? 21.16 : 11.56;
            if (camDistSq < nearCutSq) {
              const nearMin = currentWeather === "rain" ? 2.2 : 1.8;
              const nearRange = currentWeather === "rain" ? 2.4 : 1.6;
              const nearFade = smoothstep01((Math.sqrt(camDistSq) - nearMin) / nearRange);
              wScale.multiplyScalar(nearFade);
            }
            wPos.set(wx, wy, wz);
            wMat4.compose(wPos, wQuat, wScale);
            weatherInstanced.setMatrixAt(i, wMat4);
          }
        }
        weatherInstanced.instanceMatrix.needsUpdate = true;

        // 비 올 때 지면 빗방울 스플래시 링 갱신 (월드 좌표 토로이달 래핑, 1 draw call)
        const showRipples = currentWeather === "rain";
        rainRippleInst.visible = showRipples;
        if (showRipples) {
          const rippleSpan = 28;
          rainRippleBounds.center.set(cx, Math.max(0.4, playerPos.y), cz);
          rainRippleBounds.radius = 23.0;
          wQuat.identity();
          for (let i = 0; i < MAX_RAIN_RIPPLES; i += 1) {
            const r = rainRippleSeeds[i]!;
            const cycle = (elapsed * r.rate + r.phase) % 1;
            const cycleId = Math.floor(elapsed * r.rate + r.phase);
            // 매 파문 사이클마다 월드 고정 위치가 자연스럽게 바뀌도록 결정적 해시 오프셋 적용
            const jitterX = (((cycleId * 37 + i * 17) % 100) / 100 - 0.5) * 3.6;
            const jitterZ = (((cycleId * 53 + i * 29) % 100) / 100 - 0.5) * 3.6;
            const rx = r.ox + jitterX;
            const rz = r.oz + jitterZ;
            const wx = rx - Math.round((rx - cx) / rippleSpan) * rippleSpan;
            const wz = rz - Math.round((rz - cz) / rippleSpan) * rippleSpan;
            const env = Math.sin(cycle * Math.PI);
            const rScale = (0.28 + cycle * (1.84 - cycle * 0.72)) * Math.min(1, env * 3.4);
            const rGroundY = Math.max(0.05, sampleGroundHeight(wx, wz));
            wPos.set(wx, rGroundY + 0.062, wz);
            wScale.set(rScale, 1, rScale);
            wMat4.compose(wPos, wQuat, wScale);
            rainRippleInst.setMatrixAt(i, wMat4);
          }
          rainRippleMat.opacity = 0.36 * (1.0 - night * 0.14);
          rainRippleInst.instanceMatrix.needsUpdate = true;
        }
      } else {
        rainRippleInst.visible = false;
      }

      // 3D 파스텔 무지개 아치 페이드 인/아웃 갱신
      if (rainbowDuration > 0) {
        rainbowAge += dt;
        if (rainbowAge >= rainbowDuration) {
          rainbowDuration = 0;
          rainbowMesh.visible = false;
          rainbowMat.uniforms["uAlpha"]!.value = 0;
        } else {
          const fadeIn = Math.min(1, rainbowAge / 1.4);
          const fadeOut = Math.min(1, (rainbowDuration - rainbowAge) / 2.2);
          const alpha = Math.min(fadeIn, fadeOut) * (1.0 - night * 0.45);
          rainbowMesh.visible = alpha > 0.01;
          rainbowMat.uniforms["uAlpha"]!.value = alpha;
          rainbowMat.uniforms["uTime"]!.value = elapsed;
        }
      }
    },
    dispose() {
      skyGeo.dispose();
      skyMat.dispose();
      fireflyGeo.dispose();
      fireflyMat.dispose();
      meteorGeo.dispose();
      for (const slot of meteorSlots) {
        slot.mat.dispose();
      }
      weatherInstanced.dispose();
      const releaseCanvasTex = (tex: CanvasTexture): void => {
        const img = tex.image as unknown;
        if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) {
          img.width = 0;
          img.height = 0;
        }
        tex.dispose();
      };
      rainRippleInst.dispose();
      rainRippleGeo.dispose();
      rainRippleMat.dispose();
      releaseCanvasTex(rainRippleTex);
      petalWeatherGeo.dispose();
      billboardWeatherGeo.dispose();
      weatherMat.dispose();
      releaseCanvasTex(sakuraTex);
      releaseCanvasTex(snowTex);
      releaseCanvasTex(rainTex);
      releaseCanvasTex(warmGroundGlowTex);
      campfireHaloInst.dispose();
      lampHaloInst.dispose();
      windowHaloInst.dispose();
      warmHaloGeo.dispose();
      campfireHaloMat.dispose();
      lampHaloMat.dispose();
      windowHaloMat.dispose();
      rainbowGeo.dispose();
      rainbowMat.dispose();
      auroraGeo.dispose();
      auroraMat.dispose();
      dirLight.dispose();
      hemiLight.dispose();
      campfireLight.dispose();
      playerLantern.dispose();
      for (const pl of lampLights) {
        pl.dispose();
      }
      for (const pl of antennaLights) {
        pl.dispose();
      }
      allLampAnchors = [];
      campfireGroundAnchorCount = 0;
      lampGroundAnchorCount = 0;
      windowGroundAnchorCount = 0;
      if (scene.fog === fog) {
        scene.fog = null;
      }
      scene.remove(group);
    },
  };

  return rig;
}
