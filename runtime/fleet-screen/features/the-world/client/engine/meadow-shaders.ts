/**
 * 초원 씬(meadow-scene.ts) 전용 WebGL2/GLSL3 셰이더 모음.
 * - 시냇물/연못 물결·카우스틱·강둑 거품·빗방울 파문 (`BROOK_*`)
 * - 우물/분수 동심원 수면 (`FOUNTAIN_WATER_*`)
 * - 심시티 구역 호버/선택 하이라이트 링 (`HIGHLIGHT_*`)
 * - 이중 레이어 모닥불 화염·숨 쉬는 숯불 글로우·상승 불티 (`CAMPFIRE_*`)
 */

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

// 은은한 동화풍 수중 카우스틱용 경량 2D 보로노이 셀 거리
float voronoiEdge(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      o = 0.5 + 0.38 * sin(uTime * 1.15 + 6.2831 * o);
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

// 결빙 강판 위 정적 얼음 균열·결정 결용 보로노이 경계 거리 (uTime 비의존)
float voronoiIceEdge(vec2 x) {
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

void main() {
  // brook-geometry.ts의 brookProfile(x)를 픽셀 단위로 해석 계산해 다각형 직선 윤곽을 완전히 제거한다
  float wx = vWorldPos.x;
  float wz = vWorldPos.z;
  float centerZ = 14.2
    - cos(wx * 0.068) * 4.2
    + sin(wx * 0.036 + 0.35) * 4.4
    + sin(wx * 0.135 - 0.7) * 1.5;
  float eastPond = exp(-pow((wx - 19.5) / 6.2, 2.0)) * 2.15;
  float westPond = exp(-pow((wx + 31.0) / 5.4, 2.0)) * 1.55;
  float gentleBreath = 0.28 * sin(wx * 0.08 + 0.6);
  float halfWidth = max(1.35, 1.55 + eastPond + westPond + gentleBreath);

  // 완만한 자연 강변 굴곡(모래톱·잔자갈 굽이)을 더해 직선 리본 느낌 해소
  float bankOrganic = (vnoise(vWorldPos.xz * 0.42) - 0.5) * 0.14
    + (vnoise(vWorldPos.xz * 1.15) - 0.5) * 0.065
    + (vnoise(vWorldPos.xz * 3.10) - 0.5) * 0.030;
  float rawShore = abs(wz - centerZ) / halfWidth;
  // 시냇물 양끝(±164.5..171.6m) 수로 폭 자연 테이퍼링 — 샘물 바위(±170.8m) 안쪽까지 자연 유입
  float endNarrow = smoothstep(164.5, 171.6, abs(wx)) * 0.56;
  float effShore = rawShore + endNarrow + bankOrganic;

  // 목교 6기 교각·교대 부근 부드러운 물결 근접도 및 교량 하부 은은한 수면 음영
  float dMin = min(
    min(abs(wx - 8.6), abs(wx + 11.5)),
    min(
      min(abs(wx - 64.0), abs(wx + 64.0)),
      min(abs(wx - 126.0), abs(wx + 126.0))
    )
  );
  float bridgeProx = smoothstep(1.95, 0.70, dMin) * smoothstep(1.06, 0.15, effShore);
  float bridgeUnderShade = smoothstep(2.15, 0.45, dMin) * smoothstep(1.12, 0.25, effShore);

  // 픽셀 단위 잔잔한 흐름 법선 섭동으로 부드러운 물결 하이라이트 구현
  float rWave1 = sin(wx * 2.1 - uTime * 1.9 + wz * 1.3);
  float rWave2 = cos(wx * 3.4 - wz * 2.7 - uTime * 2.3);
  vec3 N = normalize(vWaveNorm + vec3((rWave1 * 0.055 + rWave2 * 0.032), 0.0, (rWave2 * 0.048 - rWave1 * 0.030)));
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  // 완만한 수심 그라데이션 (낮: 맑은 민트-에메랄드 얕은 물 → 차분한 청록 깊은 물 / 노을: 살구·호박빛 황혼 반사 / 밤: 달빛 어둠에 차분히 가라앉는 깊은 남청)
  float sunsetFactor = clamp(1.0 - abs(uNight - 0.38) * 2.8, 0.0, 1.0);
  // 노을(uNight ≈ 0.38) 구간에서 차가운 야간 수면 색이 조기 혼합되지 않도록 야간 전이를 0.46 이후로 지연 (낮=0, 밤=1 불변)
  float nightWaterT = smoothstep(0.46, 0.94, uNight);
  vec3 dayShallow = vec3(0.32, 0.72, 0.69);
  vec3 dayDeep = vec3(0.14, 0.45, 0.66);
  vec3 sunsetShallow = vec3(0.48, 0.36, 0.28);
  vec3 sunsetDeep = vec3(0.19, 0.20, 0.30);
  vec3 nightShallow = vec3(0.036, 0.092, 0.172);
  vec3 nightDeep = vec3(0.017, 0.050, 0.110);

  float depthT = smoothstep(0.12, 0.94, effShore);
  vec3 shallowCol = mix(mix(dayShallow, sunsetShallow, sunsetFactor * 0.88), nightShallow, nightWaterT);
  vec3 deepCol = mix(mix(dayDeep, sunsetDeep, sunsetFactor * 0.88), nightDeep, nightWaterT);
  vec3 waterBody = mix(deepCol, shallowCol, depthT);

  // 얕은 수변 아래 비치는 따뜻한 모래톱 & 잔자갈 점묘 블렌딩 (눈 날씨엔 은은한 겨울 강자갈 톤 조화, 야간엔 달빛 수저 유지)
  float pebMacro = vnoise(vWorldPos.xz * 2.4);
  float pebFine = vnoise(vWorldPos.xz * 7.8 + vec2(3.1, 5.7));
  float pebSpeck = smoothstep(0.62, 0.88, pebFine);
  vec3 sandDay = mix(vec3(0.56, 0.50, 0.39), vec3(0.72, 0.65, 0.51), pebMacro);
  sandDay = mix(sandDay, vec3(0.42, 0.41, 0.36), pebSpeck * 0.50);
  if (uSnow > 0.005) {
    vec3 winterPeb = mix(vec3(0.44, 0.50, 0.55), vec3(0.64, 0.70, 0.75), pebMacro);
    winterPeb = mix(winterPeb, vec3(0.35, 0.40, 0.46), pebSpeck * 0.48);
    sandDay = mix(sandDay, winterPeb, uSnow * 0.58);
  }
  vec3 sandSunset = sandDay * vec3(1.06, 0.76, 0.52);
  vec3 sandNight = sandDay * mix(vec3(0.036, 0.070, 0.132), vec3(0.056, 0.095, 0.168), uSnow);
  vec3 bedCol = mix(mix(sandDay, sandSunset, sunsetFactor * 0.78), sandNight, nightWaterT);
  float shallowClarity = smoothstep(0.52, 1.06, effShore);
  vec3 baseCol = mix(waterBody, bedCol, shallowClarity * mix(0.66, 0.28, nightWaterT));
  // 수변 가장자리 은은한 젖은 자갈 음영 + 목교 하부 수면 음영으로 경계·교대 이음새 자연 마감
  float shoreEdgeShade = smoothstep(0.72, 1.14, effShore);
  baseCol *= mix(1.0, 0.86, shoreEdgeShade * (1.0 - nightWaterT * 0.45));
  baseCol *= mix(1.0, mix(0.80, 0.86, nightWaterT), bridgeUnderShade);

  // 은은한 수중 카우스틱 (낮: 부드러운 햇살 물결 / 노을: 살구·금빛 결 / 밤: 과명도 없이 수면 결만 살리는 은은한 달빛 남청 카우스틱)
  vec2 flowUv1 = vWorldPos.xz * 0.58 + vec2(-uTime * 0.28, sin(wx * 0.20) * 0.22);
  vec2 flowUv2 = vWorldPos.xz * 0.94 + vec2(-uTime * 0.19, uTime * 0.12);
  float c1 = 1.0 - smoothstep(0.04, 0.26, voronoiEdge(flowUv1));
  float c2 = 1.0 - smoothstep(0.03, 0.22, voronoiEdge(flowUv2));
  float caustics = clamp(c1 * 0.62 + c2 * 0.36, 0.0, 1.0) * (1.0 - shallowClarity * mix(0.55, 0.24, uNight));

  vec3 dayCausticCol = mix(vec3(0.76, 0.95, 0.96), vec3(0.98, 0.74, 0.48), sunsetFactor * 0.80);
  vec3 col = mix(baseCol, dayCausticCol, caustics * 0.15 * (1.0 - uNight));
  col += vec3(0.18, 0.34, 0.56) * caustics * nightWaterT * 0.085;

  // 부드러운 수변 잔물결 & 교각 거품 (두꺼운 흰 띠 대신 반투명 속삭임 톤)
  float waveWobble = sin(wx * 2.1 - uTime * 2.4) * 0.038 + cos(wz * 2.8 + uTime * 1.9) * 0.026;
  float shorePos = effShore + waveWobble;
  float rippleBreak = smoothstep(0.32, 0.78, vnoise(vWorldPos.xz * 1.8 - vec2(uTime * 0.35, 0.0)));
  float shoreWhisper = smoothstep(0.78, 0.93, shorePos) * (1.0 - smoothstep(0.95, 1.08, shorePos)) * (0.45 + 0.55 * rippleBreak);
  float bridgeFoam = bridgeProx * smoothstep(0.28, 0.80, c1 + 0.28 * sin(wz * 4.5 - uTime * 3.2)) * 0.42;
  float foamMask = clamp(shoreWhisper * 0.36 + bridgeFoam, 0.0, 0.62) * mix(1.0, 0.36, uNight);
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

  vec3 H = normalize(L + V);
  float specBase = pow(max(dot(N, H), 0.0), mix(64.0, 88.0, uNight));
  // 비주기 유기적 물결 햇살 반짝임 (규칙 격자 흰 점묘 방지)
  float spN1 = vnoise(vWorldPos.xz * 2.35 + vec2(-uTime * 0.42, uTime * 0.16));
  float spN2 = vnoise(vWorldPos.xz * 5.10 + vec2(-uTime * 0.68, -uTime * 0.24) + vec2(7.4, 3.1));
  float glint = smoothstep(0.62, 0.88, spN1 * spN2) * (0.14 + specBase * 1.35) * (1.0 - foamMask * 0.7) * (1.0 - shallowClarity * 0.5);

  // 야간 달빛 수면 은은한 반사 경로 + 비주기 유기적 별빛 반짝임 (노을엔 nightWaterT=0으로 차가운 달빛 혼입 차단)
  vec3 moonDir = normalize(vec3(-0.46, 0.72, -0.46));
  vec3 moonH = normalize(moonDir + V);
  float moonSpec = pow(max(dot(N, moonH), 0.0), 54.0) * nightWaterT * (1.0 - shallowClarity * 0.30);
  float stN1 = vnoise(vWorldPos.xz * 2.65 + vec2(uTime * 0.18, -uTime * 0.12));
  float stN2 = vnoise(vWorldPos.xz * 6.40 - vec2(uTime * 0.24, uTime * 0.17) + vec2(11.3, 4.7));
  float starGlint = smoothstep(0.66, 0.89, stN1 * stN2) * nightWaterT * (1.0 - foamMask) * (1.0 - shallowClarity * 0.22);
  vec3 glintCol = mix(mix(vec3(1.0, 0.97, 0.88), vec3(1.0, 0.78, 0.50), sunsetFactor * 0.88), vec3(0.68, 0.82, 0.96), nightWaterT);
  col += glintCol * (specBase * mix(0.55, 0.09, uNight) + glint * mix(0.28, 0.06, uNight) + moonSpec * 0.16 + starGlint * 0.18);

  // 야간·노을 근처 가로등 & 모닥불 호박빛 수면 반사 (물결 하이라이트 위주로 얹어 남청 수면 보색 탈채도 방지)
  float warmReflGate = smoothstep(0.12, 0.52, uNight);
  if (warmReflGate > 0.01 && uWarmLightCount > 0) {
    vec3 warmAccum = vec3(0.0);
    float wrN1 = vnoise(vWorldPos.xz * 1.85 + vec2(-uTime * 0.36, uTime * 0.14));
    float wrN2 = vnoise(vWorldPos.xz * 3.80 + vec2(-uTime * 0.52, -uTime * 0.22) + vec2(4.2, 9.1));
    float rippleCrest = smoothstep(0.22, 0.86, wrN1 * 0.62 + wrN2 * 0.38);
    float rippleShimmer = 0.22 + 0.95 * rippleCrest;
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
    col += min(warmAccum, vec3(0.34, 0.24, 0.12)) * warmReflGate * (1.0 - shallowClarity * 0.25);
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

    float rainRipple = clamp((ring1 + ring2 * 0.78) * uRain * (1.0 - foamMask * 0.65), 0.0, 0.85);
    vec3 rippleCol = mix(vec3(0.90, 0.96, 0.99), vec3(0.30, 0.44, 0.64), uNight);
    col = mix(col, rippleCol, rainRipple * 0.56);
  }

  float shoreFeatherNoise = (vnoise(vWorldPos.xz * 1.75 + vec2(2.3, -1.7)) - 0.5) * 0.09
    + (pebFine - 0.5) * 0.045;
  float bankAlpha = 1.0 - smoothstep(0.66, 1.16, effShore + shoreFeatherNoise);
  float channelFade = 1.0 - smoothstep(167.5, 171.8, abs(wx));
  float waterAlpha = mix(mix(0.85, 0.93, uNight), 0.96, 1.0 - shallowClarity * 0.55) * bankAlpha * channelFade;

  // 눈 날씨(uSnow > 0) 강 전체 결빙 빙판 셰이더 (uSnow=0 맑음·비·벚꽃 완전 불변)
  if (uSnow > 0.005) {
    float iceT = smoothstep(0.06, 0.86, uSnow);
    float iceMacro = vnoise(vWorldPos.xz * 0.42 + vec2(3.1, 7.4));
    float iceFine = vnoise(vWorldPos.xz * 2.35 + vec2(8.2, 1.7));
    float iceGrain = vnoise(vWorldPos.xz * 6.8 + vec2(2.5, 5.1));
    float crackA = 1.0 - smoothstep(0.014, 0.062, voronoiIceEdge(vWorldPos.xz * 0.52 + vec2(1.4, -2.1)));
    float crackB = 1.0 - smoothstep(0.010, 0.045, voronoiIceEdge(vWorldPos.xz * 1.18 + vec2(5.7, 3.3)));
    float iceCrack = clamp(crackA * 0.78 + crackB * 0.42, 0.0, 1.0);

    // 깊은 수심 중앙은 투명한 빙청·겨울 하늘빛 얼음, 강변으로 갈수록 뽀얀 서리 빙판과 눈결
    float iceEdgeT = smoothstep(0.18, 0.94, effShore + (iceMacro - 0.5) * 0.14);
    vec3 iceDayDeep = vec3(0.56, 0.78, 0.90);
    vec3 iceDayShallow = vec3(0.82, 0.90, 0.96);
    vec3 iceSunsetDeep = vec3(0.58, 0.56, 0.68);
    vec3 iceSunsetShallow = vec3(0.76, 0.68, 0.73);
    vec3 iceNightDeep = vec3(0.10, 0.19, 0.33);
    vec3 iceNightShallow = vec3(0.20, 0.30, 0.44);

    vec3 iceDeepCol = mix(mix(iceDayDeep, iceSunsetDeep, sunsetFactor * 0.82), iceNightDeep, nightWaterT);
    vec3 iceShallowCol = mix(mix(iceDayShallow, iceSunsetShallow, sunsetFactor * 0.82), iceNightShallow, nightWaterT);
    vec3 iceCol = mix(iceDeepCol, iceShallowCol, iceEdgeT);

    // 빙판 내부 미세 기포/서리 얼룩과 정적 균열 하이라이트
    vec3 frostDustCol = mix(mix(vec3(0.91, 0.96, 0.99), vec3(0.84, 0.76, 0.78), sunsetFactor * 0.72), vec3(0.32, 0.42, 0.58), nightWaterT);
    float snowDriftOnIce = clamp(smoothstep(0.52, 0.94, effShore + (iceMacro - 0.5) * 0.34) * (0.68 + 0.32 * iceFine) + smoothstep(0.58, 0.90, iceMacro * 0.65 + iceFine * 0.35) * 0.38, 0.0, 0.90);
    iceCol = mix(iceCol, frostDustCol, snowDriftOnIce * 0.78);
    vec3 crackCol = mix(mix(vec3(0.95, 0.99, 1.0), vec3(0.96, 0.86, 0.82), sunsetFactor * 0.7), vec3(0.46, 0.60, 0.78), nightWaterT);
    iceCol = mix(iceCol, crackCol, iceCrack * (1.0 - snowDriftOnIce * 0.65) * mix(0.54, 0.34, nightWaterT));

    // 매끈한 빙판 정적 법선 프레넬 반사 + 겨울 햇살/달빛 반짝임
    vec3 iceN = normalize(vec3((iceFine - 0.5) * 0.045, 1.0, (iceGrain - 0.5) * 0.045));
    float iceFres = pow(1.0 - max(dot(iceN, V), 0.0), 2.8) * mix(0.38, 0.24, nightWaterT) * (1.0 - snowDriftOnIce * 0.55);
    vec3 iceSkyRefl = mix(mix(vec3(0.86, 0.94, 0.99), vec3(0.94, 0.74, 0.62), sunsetFactor * 0.82), vec3(0.14, 0.24, 0.40), nightWaterT);
    iceCol = mix(iceCol, iceSkyRefl, iceFres);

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

    col = mix(col, iceCol, iceT);
    waterAlpha = mix(waterAlpha, 0.96 * bankAlpha * channelFade, iceT);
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
  vLocalXZ = position.xz;
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  #else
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
  float r = clamp(length(vLocalXZ) * 2.0, 0.0, 1.0);
  // 과녁 동심원 대신 부드러운 유기적 2D 수면 일렁임 + 은은한 별빛 반사
  vec2 p = vWorldPos.xz;
  float w1 = sin(p.x * 3.8 + uTime * 1.35 + cos(p.y * 2.9 - uTime * 0.9) * 0.8) * 0.5 + 0.5;
  float w2 = cos(p.x * 5.4 - p.y * 4.6 + uTime * 1.75) * 0.5 + 0.5;
  float organicWave = w1 * 0.62 + w2 * 0.38;
  float gentleCaustic = smoothstep(0.62, 0.92, organicWave) * (1.0 - r * 0.35);
  float rimSoft = smoothstep(0.84, 0.99, r) * (0.65 + 0.35 * w1);

  vec3 dayShallow = vec3(0.20, 0.78, 0.78);
  vec3 dayDeep = vec3(0.08, 0.46, 0.76);
  vec3 nightShallow = vec3(0.028, 0.088, 0.185);
  vec3 nightDeep = vec3(0.012, 0.036, 0.098);

  vec3 shallow = mix(dayShallow, nightShallow, uNight);
  vec3 deep = mix(dayDeep, nightDeep, uNight);
  vec3 col = mix(deep, shallow, r * 0.52 + organicWave * 0.36);

  vec3 shimmerCol = mix(vec3(0.76, 0.97, 1.0), vec3(0.24, 0.42, 0.68), uNight);
  col = mix(col, shimmerCol, gentleCaustic * mix(0.28, 0.22, uNight));

  // 야간 별빛 연못 수면 위 은은한 은빛 별 반사 점묘
  float star1 = sin(p.x * 13.5 + uTime * 0.9) * cos(p.y * 12.7 - uTime * 1.1);
  float star2 = cos((p.x + p.y) * 9.8 + uTime * 1.45);
  float starTwinkle = smoothstep(0.86, 0.99, star1 * 0.65 + star2 * 0.35) * (1.0 - r * 0.5);
  col += mix(vec3(0.95, 0.99, 1.0), vec3(0.78, 0.89, 1.0), uNight) * starTwinkle * mix(0.14, 0.48, uNight);

  vec3 foam = mix(vec3(0.86, 0.96, 0.98), vec3(0.18, 0.28, 0.44), uNight * 0.90);
  col = mix(col, foam, clamp(rimSoft * mix(0.45, 0.26, uNight), 0.0, 0.55));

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

export const HIGHLIGHT_FRAGMENT = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform vec3 uColor;
uniform float uTime;
uniform float uSelected;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float angle = atan(p.y, p.x);
  float pulse = 0.84 + 0.16 * sin(uTime * (uSelected > 0.5 ? 3.8 : 2.6));

  // 외곽 발광 링
  float outerRing = smoothstep(0.98, 0.94, r) * smoothstep(0.82, 0.89, r);
  float dash = smoothstep(-0.1, 0.25, sin(angle * 16.0 - uTime * 2.4));
  float ringAlpha = outerRing * mix(0.45 + dash * 0.55, 0.95, uSelected) * pulse;

  // 선택 시 내부 이중 링 + 4개 심시티 코너 아크 강조
  float innerRing = uSelected * smoothstep(0.79, 0.76, r) * smoothstep(0.69, 0.73, r) * 0.65;
  float cornerArc = uSelected * smoothstep(0.55, 0.85, abs(cos(angle * 2.0))) * smoothstep(1.0, 0.95, r) * smoothstep(0.87, 0.91, r) * 0.55;

  // 바닥 은은한 반투명 워시
  float fill = smoothstep(0.90, 0.15, r) * mix(0.14, 0.22, uSelected);

  float alpha = clamp(ringAlpha + innerRing + cornerArc + fill, 0.0, 0.92);
  vec3 col = mix(uColor, vec3(1.0, 0.98, 0.92), (outerRing * 0.35 + cornerArc * 0.45));
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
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

export const HOLO_TABLE_RING_FRAGMENT = /* glsl */ `
in vec2 vUv;
in vec3 vColor;
in float vSeed;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float ang = atan(p.y, p.x);
  float outerRing = smoothstep(0.98, 0.92, r) * smoothstep(0.78, 0.86, r);
  float ticks = smoothstep(0.15, 0.55, sin(ang * 12.0 - uTime * 2.2 + vSeed));
  float innerRing = smoothstep(0.58, 0.54, r) * smoothstep(0.45, 0.50, r);
  float innerDash = smoothstep(-0.2, 0.35, sin(ang * 6.0 + uTime * 3.1 + vSeed));

  // 회전 레이더 스캔선 + 중앙 좌표 십자
  float scan = smoothstep(0.84, 0.99, cos(ang - uTime * 2.6 - vSeed)) * smoothstep(0.90, 0.14, r) * 0.42;
  float crossH = smoothstep(0.045, 0.012, abs(p.y)) * smoothstep(0.62, 0.08, abs(p.x)) * 0.45;
  float crossV = smoothstep(0.045, 0.012, abs(p.x)) * smoothstep(0.62, 0.08, abs(p.y)) * 0.45;
  float coreDot = smoothstep(0.16, 0.04, r) * (0.72 + 0.28 * sin(uTime * 4.5 + vSeed));

  float pattern = outerRing * (0.55 + ticks * 0.45)
    + innerRing * (0.45 + innerDash * 0.55) * 0.85
    + scan + crossH + crossV + coreDot;
  float baseWash = smoothstep(0.92, 0.10, r) * 0.16;

  float alpha = clamp(pattern * 0.78 + baseWash, 0.0, 0.92) * (0.85 + uNight * 0.25);
  if (alpha < 0.02) discard;

  vec3 col = mix(vColor, vec3(0.94, 0.99, 1.0), clamp(coreDot * 0.65 + outerRing * 0.35, 0.0, 0.85));
  col *= 1.05 + uNight * 0.35;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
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
out vec3 vWorldPos;
out float vRoadEdge;
out float vLampWarm;

void main() {
  vRoadEdge = aRoadEdge;
  vLampWarm = aLampWarm;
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
  if (abs(vWorldPos.x) < 134.0) {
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
  float plazaFade = smoothstep(3.8 * 3.8, 5.2 * 5.2, dot(plazaXZ, plazaXZ));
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
in vec3 vWorldPos;
in float vRoadEdge;
in float vLampWarm;
out vec4 fragColor;

uniform float uNight;
uniform float uSnow;
uniform vec3 uSunDir;
uniform sampler2D uRoadGravel;

${ROAD_RIBBON_ALPHA_PREAMBLE}

void main() {
  // 월드 좌표로 마을의 자갈 범프를 이어 쓴다. discard 전에 미분해야 경계에서도 올바른 밉을 고른다.
  vec2 gravelUv = mat2(0.36, -0.14, 0.14, 0.36) * vWorldPos.xz;
  vec2 gravelDx = dFdx(gravelUv);
  vec2 gravelDy = dFdy(gravelUv);
${ROAD_RIBBON_MASK_BODY}

  // 발길에 다져진 크림빛 흙은 폭이 완만하게 변하고, 잔돌은 덜 밟힌 길섶에 도드라진다.
  float wearEdge = vRoadEdge + (nBroad - 0.5) * 0.18 + (nFine - 0.5) * 0.09;
  float worn = 1.0 - smoothstep(0.12, 0.46, wearEdge);
  float shoulder = smoothstep(0.38, 0.84, dEdge);
  float gravel = textureGrad(uRoadGravel, gravelUv, gravelDx, gravelDy).r - 0.38;
  vec3 base = mix(vec3(0.64, 0.48, 0.28), vec3(0.46, 0.32, 0.17), shoulder);
  base += vec3(0.11, 0.12, 0.105) * worn * (0.50 + nBroad);
  base *= 0.86 + nBroad * 0.14 + nFine * 0.14;
  base += vec3(0.46, 0.45, 0.43) * gravel * (1.0 - 0.74 * worn);

  // 태양광 · 노을 · 밤하늘 색조 반응 (밤에는 잔디보다 차분한 따뜻한 밤흙 톤으로 가라앉히고 가로등 아래만 은은한 호박빛)
  float sunset = clamp(1.0 - abs(uNight - 0.38) * 2.6, 0.0, 1.0);
  float sunLift = clamp(uSunDir.y * 0.58 + 0.56, 0.62, 1.12);
  vec3 dayCol = base * sunLift;
  vec3 sunsetCol = base * vec3(1.04, 0.72, 0.48);
  vec3 nightCol = base * vec3(0.056, 0.056, 0.072);
  vec3 col = mix(mix(dayCol, sunsetCol, sunset * 0.62), nightCol, smoothstep(0.32, 0.95, uNight));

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

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;
