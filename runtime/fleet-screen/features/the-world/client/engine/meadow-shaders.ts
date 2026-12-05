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

export const BROOK_VERTEX = /* glsl */ `
uniform float uTime;
out vec3 vWorldPos;
out vec3 vWaveNorm;
out float vShore;
out float vBridgeProx;

void main() {
  vec3 lp = position;
  float w1 = sin(lp.x * 0.68 - uTime * 2.1) * cos(lp.z * 0.62 + uTime * 1.65) * 0.032;
  float w2 = sin((lp.x * 1.25 - lp.z * 0.95) - uTime * 2.85) * 0.016;
  lp.y += w1 + w2;
  vWaveNorm = normalize(vec3(
    -0.045 * cos(lp.x * 0.68 - uTime * 2.1),
    1.0,
    -0.045 * sin(lp.z * 0.62 + uTime * 1.65)
  ));
  vec4 wp = modelMatrix * vec4(lp, 1.0);
  vWorldPos = wp.xyz;

  // brook-geometry.ts의 brookProfile(x)와 100% 동일한 S자 곡류 강변 거리 계산
  float centerZ = 14.2
    - cos(wp.x * 0.068) * 4.2
    + sin(wp.x * 0.036 + 0.35) * 4.4
    + sin(wp.x * 0.135 - 0.7) * 1.5;
  float eastPond = exp(-pow((wp.x - 19.5) / 6.2, 2.0)) * 2.15;
  float westPond = exp(-pow((wp.x + 31.0) / 5.4, 2.0)) * 1.55;
  float gentleBreath = 0.28 * sin(wp.x * 0.08 + 0.6);
  float halfWidth = max(1.35, 1.55 + eastPond + westPond + gentleBreath);
  vShore = clamp(abs(wp.z - centerZ) / halfWidth, 0.0, 1.5);

  // 중앙 2기 + 중외곽 2기 + 외곽 2기 = 총 6개 목교 교각 부근 물결 거품 근접도
  float dMin = min(
    min(abs(wp.x - 8.6), abs(wp.x + 11.5)),
    min(
      min(abs(wp.x - 64.0), abs(wp.x + 64.0)),
      min(abs(wp.x - 126.0), abs(wp.x + 126.0))
    )
  );
  vBridgeProx = smoothstep(1.90, 0.72, dMin) * smoothstep(0.92, 0.15, vShore);

  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const BROOK_FRAGMENT = /* glsl */ `
in vec3 vWorldPos;
in vec3 vWaveNorm;
in float vShore;
in float vBridgeProx;
out vec4 fragColor;

uniform float uTime;
uniform float uNight;
uniform float uRain;
uniform vec3 uSunDir;

vec2 hash22(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

// 지브리 / 윈드웨이커 스타일 카우스틱 링용 경량 2D 보로노이 셀 거리
float voronoiEdge(vec2 x) {
  vec2 n = floor(x);
  vec2 f = fract(x);
  float md = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      o = 0.5 + 0.42 * sin(uTime * 1.35 + 6.2831 * o);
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
  vec3 N = normalize(vWaveNorm);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  // 에메랄드 얕은 물 → 맑은 코발트 깊은 물 그라데이션 (낮 · 노을 · 밤 깊은 달빛 남청색 연동)
  float sunsetFactor = clamp(1.0 - abs(uNight - 0.38) * 2.8, 0.0, 1.0);
  vec3 dayEmerald = vec3(0.22, 0.80, 0.78);
  vec3 dayCobalt = vec3(0.08, 0.50, 0.82);
  vec3 sunsetShallow = vec3(0.36, 0.58, 0.68);
  vec3 sunsetDeep = vec3(0.16, 0.30, 0.54);
  vec3 nightShallow = vec3(0.024, 0.072, 0.155);
  vec3 nightDeep = vec3(0.010, 0.028, 0.078);

  // 시냇물 양끝(±156..170.5m) 수로 폭 자연 테이퍼링 (직사각형 절단 제거)
  float endNarrow = smoothstep(156.0, 170.5, abs(vWorldPos.x)) * 0.72;
  float effShore = vShore + endNarrow;

  float depthT = smoothstep(0.18, 0.92, effShore);
  vec3 shallowCol = mix(mix(dayEmerald, sunsetShallow, sunsetFactor * 0.65), nightShallow, uNight);
  vec3 deepCol = mix(mix(dayCobalt, sunsetDeep, sunsetFactor * 0.65), nightDeep, uNight);
  vec3 baseCol = mix(deepCol, shallowCol, depthT);

  // 2중 흐르는 윈드웨이커 스타일 카우스틱 물결망
  vec2 flowUv1 = vWorldPos.xz * 0.68 + vec2(-uTime * 0.36, sin(vWorldPos.x * 0.22) * 0.25);
  vec2 flowUv2 = vWorldPos.xz * 1.08 + vec2(-uTime * 0.24, uTime * 0.16);
  float c1 = 1.0 - smoothstep(0.03, 0.18, voronoiEdge(flowUv1));
  float c2 = 1.0 - smoothstep(0.02, 0.15, voronoiEdge(flowUv2));
  float caustics = clamp(c1 * 0.75 + c2 * 0.45, 0.0, 1.0);

  vec3 causticCol = mix(vec3(0.76, 0.98, 1.0), vec3(0.14, 0.25, 0.46), uNight);
  vec3 col = mix(baseCol, causticCol, caustics * mix(0.28, 0.11, uNight));

  // 강둑(shoreline) & 목교 교각 하얀 물거품 테두리 (야간엔 차분한 달빛 은청색)
  float waveWobble = sin(vWorldPos.x * 2.4 - uTime * 3.1) * 0.05 + cos(vWorldPos.z * 3.2 + uTime * 2.2) * 0.035;
  float shorePos = effShore + waveWobble;
  float shoreBand = smoothstep(0.76, 0.92, shorePos) * (1.0 - smoothstep(0.98, 1.12, shorePos));
  float innerFroth = smoothstep(0.60, 0.78, shorePos) * (1.0 - smoothstep(0.94, 1.06, shorePos)) * c1 * 0.58;
  float bridgeFoam = vBridgeProx * smoothstep(0.20, 0.75, c1 + 0.35 * sin(vWorldPos.z * 5.0 - uTime * 4.0)) * 0.75;
  float foamMask = clamp(shoreBand * 0.88 + innerFroth + bridgeFoam, 0.0, 1.0) * mix(1.0, 0.56, uNight);
  vec3 foamCol = mix(vec3(0.95, 0.99, 1.0), vec3(0.18, 0.28, 0.44), uNight * 0.92);
  col = mix(col, foamCol, foamMask);

  // 프레넬 하늘 반사 + 태양/달빛 은빛 별 반짝임(sparkle glints)
  float fres = pow(1.0 - max(dot(N, V), 0.0), 2.8) * mix(0.38, 0.28, uNight);
  vec3 skyRefl = mix(mix(vec3(0.72, 0.93, 1.0), vec3(0.98, 0.68, 0.48), sunsetFactor * 0.75), vec3(0.06, 0.13, 0.27), uNight);
  col = mix(col, skyRefl, fres * (1.0 - foamMask * 0.6));

  vec3 H = normalize(L + V);
  float specBase = pow(max(dot(N, H), 0.0), mix(72.0, 96.0, uNight));
  float sparkleNoise = sin(vWorldPos.x * 7.5 - uTime * 4.4) * cos(vWorldPos.z * 6.8 + uTime * 3.6);
  float glint = smoothstep(0.66, 0.97, sparkleNoise) * (0.30 + specBase * 2.0) * (1.0 - foamMask * 0.7);
  // 야간 잔잔한 수면 위 은빛 별 반사 점묘
  float starCell = sin(vWorldPos.x * 11.4 + sin(vWorldPos.z * 5.2 + uTime * 0.8)) * cos(vWorldPos.z * 10.8 - uTime * 1.4);
  float starGlint = smoothstep(0.88, 0.995, starCell) * uNight * (1.0 - foamMask);
  vec3 glintCol = mix(vec3(1.0, 0.98, 0.88), vec3(0.74, 0.86, 1.0), uNight);
  col += glintCol * (specBase * mix(0.85, 0.42, uNight) + glint * mix(0.55, 0.24, uNight) + starGlint * 0.52);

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
    vec3 rippleCol = mix(vec3(0.92, 0.98, 1.0), vec3(0.32, 0.46, 0.68), uNight);
    col = mix(col, rippleCol, rainRipple * 0.62);
  }

  float bankAlpha = 1.0 - smoothstep(0.92, 1.08, effShore);
  float channelFade = 1.0 - smoothstep(156.0, 170.5, abs(vWorldPos.x));
  float waterAlpha = mix(0.88, 0.95, foamMask) * bankAlpha * channelFade;
  if (waterAlpha < 0.02) discard;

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
 * 지형 표면을 따라 끊김 없이 흐르는 동화풍 곡선 흙길 리본 셰이더 (단일 병합 BufferGeometry 1 draw call).
 * - UV.x 기반 부드러운 가장자리 페더링 + 잔자갈/모래 질감 노이즈 + 시냇물 수로 자동 알파 컷.
 */
export const ROAD_RIBBON_VERTEX = /* glsl */ `
in float aEndFade;
out vec2 vUv;
out vec3 vWorldPos;
out float vEndFade;

void main() {
  vUv = uv;
  vEndFade = aEndFade;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const ROAD_RIBBON_FRAGMENT = /* glsl */ `
in vec2 vUv;
in vec3 vWorldPos;
in float vEndFade;
out vec4 fragColor;

uniform float uNight;
uniform vec3 uSunDir;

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

void main() {
  // 시냇물 수로 위에서는 물과 겹치지 않도록 자동 페이드아웃 (brook-geometry.ts 100% 일치)
  if (abs(vWorldPos.x) < 86.5) {
    float centerZ = 14.2
      - cos(vWorldPos.x * 0.068) * 4.2
      + sin(vWorldPos.x * 0.036 + 0.35) * 4.4
      + sin(vWorldPos.x * 0.135 - 0.7) * 1.5;
    float eastPond = exp(-pow((vWorldPos.x - 19.5) / 6.2, 2.0)) * 2.15;
    float westPond = exp(-pow((vWorldPos.x + 31.0) / 5.4, 2.0)) * 1.55;
    float gentleBreath = 0.28 * sin(vWorldPos.x * 0.08 + 0.6);
    float halfW = max(1.35, 1.55 + eastPond + westPond + gentleBreath);
    float edgeDist = abs(vWorldPos.z - centerZ) - halfW;
    if (edgeDist < 0.08) discard;
  }

  float nBroad = roadNoise(vWorldPos.xz * 0.42);
  float nFine = roadNoise(vWorldPos.xz * 3.4);
  float nPebble = roadNoise(vWorldPos.xz * 9.5);

  // 유기적인 시골길 폭 흔들림 & 부드러운 풀밭 경계 페더링 (중앙 광장 석재 코어는 자연스럽게 개방)
  float edgeWobble = (nBroad - 0.5) * 0.17 + (nFine - 0.5) * 0.055;
  float u = vUv.x + edgeWobble;
  float across = smoothstep(0.03, 0.27, u) * smoothstep(0.97, 0.73, u);
  float plazaFade = smoothstep(3.8, 5.2, length(vWorldPos.xz - vec2(0.0, -1.6)));
  float alpha = across * clamp(vEndFade, 0.0, 1.0) * plazaFade * 0.94;
  if (alpha < 0.02) discard;

  // 중앙은 밝은 크림 황토, 가장자리는 살짝 진한 따뜻한 흙 + 잔자갈 하이라이트 (선형 색공간 보정 → cPath 0xdac49b 자연 매칭)
  float centerBand = 1.0 - smoothstep(0.0, 0.44, abs(vUv.x - 0.5));
  vec3 dirtEdge = vec3(0.42, 0.30, 0.16);
  vec3 dirtMid = vec3(0.66, 0.52, 0.32);
  vec3 dirtSun = vec3(0.80, 0.67, 0.45);
  vec3 base = mix(dirtEdge, dirtMid, 0.44 + centerBand * 0.56);
  base = mix(base, dirtSun, smoothstep(0.55, 0.88, nFine) * 0.30 + smoothstep(0.76, 0.96, nPebble) * 0.24);
  base *= 0.92 + nBroad * 0.14;

  // 태양광 · 노을 · 밤하늘 색조 반응 (지형 정점 컬러와 자연스럽게 융합)
  float sunset = clamp(1.0 - abs(uNight - 0.38) * 2.6, 0.0, 1.0);
  float sunLift = clamp(uSunDir.y * 0.58 + 0.56, 0.62, 1.12);
  vec3 dayCol = base * sunLift;
  vec3 sunsetCol = base * vec3(1.04, 0.72, 0.48);
  vec3 nightCol = base * vec3(0.22, 0.30, 0.48);
  vec3 col = mix(mix(dayCol, sunsetCol, sunset * 0.62), nightCol, smoothstep(0.32, 0.95, uNight));

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;
