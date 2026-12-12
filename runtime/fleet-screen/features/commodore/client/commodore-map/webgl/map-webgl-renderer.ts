import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  DynamicDrawUsage,
  LineSegments,
  Mesh,
  NormalBlending,
  PerspectiveCamera,
  Points,
  Quaternion,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import type { MapBranchKey, MapNode } from "../map-graph.js";
import { mapPaletteToRgb, type MapPalette } from "../map-palette.js";
import { rng32 } from "../map-random.js";
import {
  clampMapInsets,
  type MapFitInsets,
  type MapProjectedNode,
  type MapRenderer,
  type PositionedMapModel,
} from "../map-renderers.js";
import { prefersReducedMotion } from "../../motion.js";

export type { MapFitInsets };

/**
 * three.js WebGL2 렌더러 — 생체 시냅스 광학 + 절제된 성도 극좌표(A+B 절충안).
 * 이 파일과 three는 지도를 열 때만 받는 지연 청크다.
 *
 * - 후처리 블룸 없이 네이티브 MSAA + 분석 SDF 셰이더로 그려 다크의 백색 포화·배경 안개와
 *   라이트의 Beer-Lambert 수채화 얼룩을 모두 제거한다.
 * - z=0 평면에 절제된 극좌표 눈금·6갈래 구역 틴트·사령관 톤 코어 광원을 두어 360° 회전 시
 *   공간 지형이 함께 기울어지며, 연결선은 화면 공간 폭을 가진 2차 베지에 시냅스 리본으로 그린다.
 * - 카메라는 정면이 기본이고 자동 회전은 없다(결정 ff40284e) — 끌 때만 돌고 손을 떼면 머문다.
 * - WebGL2 컨텍스트 1개. CSP 때문에 blob 워커·WASM·eval은 쓰지 않는다.
 */

export interface MapWebglRenderer extends MapRenderer {
  /** 맞춤 보기 여백 갈아끼우기. 기본값은 아래 `DEFAULT_INSETS`. */
  setFitInsets(insets: MapFitInsets): void;
}

const DEFAULT_INSETS: MapFitInsets = { top: 36, right: 36, bottom: 36, left: 36 };

/** 배치(반지름 ≈1.8) → 무대 단위(반지름 ≈380). */
const WORLD_SCALE = 200;
const FOV_DEG = 42;
const FIT_MARGIN = 1.05;
const Z_SCALE_MAX = 2.4;
const STRETCH_MAX = 1.85;
const STRETCH_Y_MAX = 1.25;
/** 정규 반지름 1 안에 본체와 외곽 고리·레티클을 모두 담는다. */
const SPRITE_K = 4.6;
const BODY_NORM_R = 0.42;
const CORE_NORM_R = 0.49;

/** 장치 한계에 닿아도 핵·갈래·기억의 위계를 남긴다. GPU와 project/pick이 함께 쓴다. */
function spriteLimit(kind: MapNode["kind"], maxPx: number): number {
  if (kind === "core") return maxPx;
  if (kind === "branch" || kind === "description") return maxPx * 0.86;
  return maxPx * 0.60;
}
/** 설명 마름모의 수평 꼭짓점 반지름 배율(본체 R 대비). */
const DESCRIPTION_DIAMOND_TIP = 1.22;
const MAX_SPRITE_CSS = 84;
const FOCUS_RANGE_MIN = 160;
const FOCUS_RANGE_RATIO = 0.36;
const MIN_HIT_PX = 6;
const MAX_PIXEL_RATIO = 1.75;
const ZOOM_MIN = 0.2;
const ZOOM_MAX = 2.6;
/** 끌기 감도(rad/px) — 각도 제한 없이 360도 돈다. */
const DRAG_RAD_PER_PX = 0.0045;
const DRAG_THRESHOLD_PX = 3;
const FIT_TWEEN_MS = 450;
const FOCUS_TWEEN_MS = 380;
/** 맥동·시냅스 펄스 간격 — 움직임이 없을 때는 30fps로 절약한다. */
const PULSE_FRAME_MS = 33;
/** 밀도 보정 구간 — 규모 40~200 사이에서 반경·알파를 완만하게 조절한다. */
const CROWD_FROM = 40;
const CROWD_TO = 200;
/** 곡선 시냅스 리본의 세그먼트 수(엣지 1개당 12구간 = 24삼각형). */
const EDGE_SEGMENTS = 12;

// ── 셰이더 ───────────────────────────────────────────────────────────────────

const SECTOR_BRANCHES: readonly MapBranchKey[] = ["description", "theater", "lessons", "crew", "person"];

/** Layer 0a: 갈래별 성운과 사령관 정체성 톤 중앙 광원. */
const BACKDROP_PLANE_VERTEX = /* glsl */ `
varying vec2 vLocal;
void main() {
  vLocal = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const BACKDROP_PLANE_FRAGMENT = /* glsl */ `
uniform float uRadius;
uniform float uLight;
uniform float uFocusDim;
uniform float uTime;
uniform float uMotion;
uniform vec3 uCoreRgb;
const int BRANCHES = ${SECTOR_BRANCHES.length};
uniform vec3 uBranchRgb[BRANCHES];
uniform vec2 uBranchDir[BRANCHES];
varying vec2 vLocal;

void main() {
  vec2 p = vLocal / uRadius;
  float r = length(p);
  if (r > 1.25) discard;
  // 좁은 중심광과 기울어진 먼 성운을 분리해 핵 주위의 암부를 남긴다.
  float breath = uMotion > 0.5 ? 1.0 + 0.035 * sin(uTime * 1.15) : 1.0;
  float glow = exp(-r * r * 38.0 / breath);
  float band = p.x - 0.48 * p.y + 0.23 * p.y * p.y + 0.17;
  float haze = exp(-band * band * 12.0) * (1.0 - smoothstep(0.15, 1.24, r));
  float alpha = (0.17 * glow + 0.082 * haze) * mix(1.0, 0.39, uLight) * mix(1.0, 0.55, uFocusDim);
  vec3 col = uCoreRgb * alpha;

  // 각 갈래의 축을 따라 넓어지고 휘는 색 띠. 숨긴 갈래는 방향 벡터가 0이다.
  float envelope = (1.0 - smoothstep(0.53, 1.22, r)) * mix(0.14, 0.064, uLight) * mix(1.0, 0.35, uFocusDim);
  for (int i = 0; i < BRANCHES; i++) {
    vec2 axis = uBranchDir[i];
    float along = dot(p, axis);
    float across = dot(p, vec2(-axis.y, axis.x)) + along * (along - 0.35) * 0.36;
    float spread = 0.055 + r * 0.22;
    float ridge = 1.0 - smoothstep(0.0, spread, abs(across));
    float wa = envelope * smoothstep(0.08, 0.39, along) * ridge;
    col += uBranchRgb[i] * wa;
    alpha += wa;
  }

  if (alpha <= 0.001) discard;
  vec3 outCol = col / max(alpha, 0.0001);
  gl_FragColor = vec4(outCol, clamp(alpha, 0.0, 0.32));
}`;

/** Layer 0b: 보정된 극좌표 링·나침반 틱·십자선. */
const GUIDE_VERTEX = /* glsl */ `
attribute float aAlpha;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const GUIDE_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uFocusDim;
varying float vAlpha;
void main() {
  float a = vAlpha * mix(1.0, 0.45, uFocusDim);
  if (a <= 0.002) discard;
  gl_FragColor = vec4(uColor, a);
}`;

/** Layer 0c: 다크 전용 미세 심도 성진(드래그 회전 시 3D 시차). */
const DUST_VERTEX = /* glsl */ `
attribute float aPhase;
attribute float aSize;
uniform float uPixelRatio;
uniform float uFocus;
uniform float uTime;
uniform float uMotion;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float tw = uMotion > 0.5 ? (0.5 + 0.5 * sin(uTime * 0.9 + aPhase)) : 0.5;
  float depthScale = clamp(uFocus / max(1.0, -mv.z), 0.68, 1.36);
  vAlpha = (0.19 + 0.31 * smoothstep(1.5, 3.8, aSize) + 0.12 * tw) * depthScale;
  gl_PointSize = aSize * uPixelRatio * depthScale;
  gl_Position = projectionMatrix * mv;
}`;

const DUST_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uLight;
varying float vAlpha;
void main() {
  if (uLight > 0.5) discard;
  float d = length(gl_PointCoord * 2.0 - 1.0);
  if (d > 1.0) discard;
  float core = 1.0 - smoothstep(0.08, 0.95, d);
  gl_FragColor = vec4(uColor, core * vAlpha);
}`;

/** Layer 1: 화면 공간 두께·곡률·점선·시냅스 펄스를 갖는 2차 베지에 축삭 리본. */
const RIBBON_VERTEX = /* glsl */ `
attribute vec3 aTangent;
attribute float aSide;
attribute float aU;
attribute float aDist;
attribute float aWidth;
attribute float aAlpha;
attribute float aDash;
attribute float aTrunk;
attribute float aPulse;
attribute float aPhase;
attribute vec3 aColorA;
attribute vec3 aColorB;

uniform vec2 uResolution;
uniform float uLight;
uniform float uFocus;
uniform float uRange;

varying float vSide;
varying float vU;
varying float vDist;
varying float vWidth;
varying float vAlpha;
varying float vDash;
varying float vPulse;
varying float vPhase;
varying vec3 vColorA;
varying vec3 vColorB;
varying float vSheath;

void main() {
  vSide = aSide;
  vU = aU;
  vDist = aDist;
  vDash = aDash;
  vPulse = aPulse;
  vPhase = aPhase;
  vColorA = aColorA;
  vColorB = aColorB;

  if (aAlpha <= 0.001 || aWidth <= 0.01) {
    vSheath = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec4 clipNext = projectionMatrix * modelViewMatrix * vec4(position + aTangent, 1.0);
  vec2 ndcPos = clipPos.xy / max(abs(clipPos.w), 0.0001);
  vec2 ndcNext = clipNext.xy / max(abs(clipNext.w), 0.0001);
  vec2 dirPx = (ndcNext - ndcPos) * uResolution * 0.5;
  float dirLen = length(dirPx);
  vec2 normalPx = dirLen > 0.0001 ? vec2(-dirPx.y, dirPx.x) / dirLen : vec2(0.0, 1.0);

  // 클립 w는 카메라에서 본 깊이. 멀어진 연결만 가늘고 어둡게 하되 강조 경로는 지킨다.
  float relief = clamp((uFocus - clipPos.w) / uRange, -1.0, 1.0);
  if (aPulse > 1.5) relief *= 0.22;
  float taper = 1.0 - 0.48 * aTrunk * aU;
  vWidth = aWidth * taper * (1.0 + relief * 0.23);
  vAlpha = aAlpha * (1.0 + min(0.0, relief) * 0.48);
  // 피복은 줄기·강조 경로에만 놓아 중립 링크가 겹쳐도 면으로 번지지 않게 한다.
  vSheath = (aTrunk > 0.5 || aPulse > 1.5) ? mix(3.4, 1.3, uLight) : 0.0;
  float halfPx = vWidth * 0.5 + 0.9 + vSheath;
  vec2 offsetNdc = normalPx * aSide * halfPx * (2.0 / uResolution);
  clipPos.xy += offsetNdc * clipPos.w;
  gl_Position = clipPos;
}`;

const RIBBON_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uMotion;
uniform float uLight;
uniform vec3 uFreshRgb;

varying float vSide;
varying float vU;
varying float vDist;
varying float vWidth;
varying float vAlpha;
varying float vDash;
varying float vPulse;
varying float vPhase;
varying vec3 vColorA;
varying vec3 vColorB;
varying float vSheath;

void main() {
  if (vAlpha <= 0.001) discard;

  float halfTotal = vWidth * 0.5 + 0.9 + vSheath;
  float distPx = abs(vSide) * halfTotal;
  float halfCore = vWidth * 0.5;

  // 중심 섬유 안티앨리어싱
  float coreMask = 1.0 - smoothstep(max(0.0, halfCore - 0.35), halfCore + 0.65, distPx);

  // 목표·출처 점선 처리
  float dashMask = 1.0;
  if (vDash > 0.5) {
    float cyc = mod(vDist, 14.0);
    dashMask = smoothstep(0.0, 1.0, cyc) * (1.0 - smoothstep(5.5, 6.8, cyc));
  }

  vec3 baseCol = mix(vColorA, vColorB, vU);
  float coverage = coreMask;
  vec3 outCol = baseCol;
  if (vSheath > 0.0) {
    // 단면 한쪽으로 치우친 가는 심선. 밝은 바탕에서는 반대쪽 유색 가장자리를 남긴다.
    float across = vSide * halfTotal;
    float strand = 1.0 - smoothstep(0.10, 0.72, abs(across + halfCore * 0.32));
    float edge = smoothstep(-halfCore, halfCore, across);
    float sheath = 1.0 - smoothstep(halfCore, halfCore + vSheath, distPx);
    coverage = max(coreMask, sheath * mix(0.29, 0.12, uLight));
    outCol = mix(baseCol * (1.0 - edge * 0.27), vec3(1.0), strand * mix(0.77, 0.47, uLight));
  }
  float outAlpha = coverage * vAlpha * dashMask;

  // 시냅스 펄스 — 줄기·명시 링크·호버 경로를 따라 흐르는 부드러운 신호 패킷
  if (vPulse > 0.5 && uMotion > 0.5) {
    float speed = vPulse > 1.5 ? 0.56 : 0.30;
    float head = fract(uTime * speed + vPhase);
    float dU = abs(vU - head);
    dU = min(dU, 1.0 - dU);
    float packet = exp(-dU * dU * 190.0);
    float radial = exp(-pow(distPx / max(vWidth * 1.15 + 1.4, 1.6), 2.0));
    float pIntensity = packet * radial * dashMask;
    vec3 sparkCol = vPulse > 1.5
      ? mix(uFreshRgb, vec3(1.0), uLight > 0.5 ? 0.0 : 0.45)
      : mix(baseCol, vec3(1.0), uLight > 0.5 ? 0.05 : 0.55);
    outCol = mix(outCol, sparkCol, clamp(pIntensity * 0.9, 0.0, 1.0));
    outAlpha = max(outAlpha, pIntensity * mix(0.92, 0.78, uLight));
  }

  if (outAlpha <= 0.002) discard;
  gl_FragColor = vec4(outCol, clamp(outAlpha, 0.0, 0.98));
}`;

/** Layer 2: 다중 도형 SDF 광학 노드(구슬 · 사령관 핵 · 허브 · 마름모 정보 · 중공 목표 · +N 묶음). */
const POINT_VERTEX = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
attribute float aShape;
attribute float aFresh;
attribute float aStale;
attribute float aActive;

uniform float uScale;
uniform float uFocus;
uniform float uRange;
attribute float aMaxPx;
uniform float uLight;

varying vec3 vColor;
varying float vAlpha;
varying vec3 vKey;
varying float vShape;
varying float vFresh;
varying float vStale;
varying float vActive;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float depth = max(-mv.z, 1.0);
  float farSide = smoothstep(0.0, uRange, depth - uFocus);
  // 조명은 월드에 고정한다. gl_PointCoord는 카메라와 달리 아래가 +Y다.
  vKey = mat3(viewMatrix) * normalize(vec3(-0.58, 0.64, 0.78));
  vKey.y = -vKey.y;
  vShape = aShape;
  vColor = aColor;
  vFresh = aFresh;
  vStale = aStale;
  vActive = aActive;

  // 앞쪽 외피는 뒤의 선을 차폐하고 멀어진 구슬만 물러난다. 선택점은 거리에 묻히지 않는다.
  vAlpha = aAlpha * (1.0 - farSide * mix(0.42, 0.32, uLight) * (1.0 - step(0.5, aActive)));
  gl_PointSize = min(aSize * uScale / depth, aMaxPx);
  gl_Position = projectionMatrix * mv;
}`;

const POINT_FRAGMENT = /* glsl */ `
uniform float uLight;
uniform float uTime;
uniform float uMotion;
uniform vec3 uFreshRgb;
uniform vec3 uStaleRgb;
uniform vec3 uInkRgb;
uniform vec3 uStageRgb;

varying vec3 vColor;
varying float vAlpha;
varying vec3 vKey;
varying float vShape;
varying float vFresh;
varying float vStale;
varying float vActive;

// 직선 점선 고리 마스크
float ringMask(float d, float r, float halfW) {
  return 1.0 - smoothstep(halfW - 0.015, halfW + 0.022, abs(d - r));
}

// 정반사는 시선·월드 광원의 이등분선을, 안쪽으로 모인 빛은 그 반대쪽 곡면을 따른다.
vec4 shadeBead(vec2 q, int shape) {
  float d = length(q);
  float mask = 1.0 - smoothstep(0.95, 1.05, d);
  if (mask <= 0.001) return vec4(0.0);
  vec3 n = vec3(q, sqrt(max(0.0, 1.0 - dot(q, q))));
  vec3 halfDir = normalize(vKey + vec3(0.0, 0.0, 1.01));
  float facing = clamp(dot(n, vKey), 0.0, 1.0);
  float reflection = clamp(dot(n, halfDir), 0.0, 1.0);
  float glint = pow(reflection, 48.0);
  float gloss = pow(reflection, 9.0);
  float back = max(-dot(q, vKey.xy), 0.0);
  float lens = ringMask(d, 0.78, 0.10) * back;
  vec3 lit = vColor * (0.51 + 0.42 * facing + 0.15 * n.z);
  lit = mix(lit, mix(vColor, vec3(1.0), 0.54), lens * 0.92);

  if (shape == 1) {
    // 유리 외피 속 진주 핵. 맥동은 광량만 바꿔 투영 반경과 클릭 경계를 고정한다.
    float breath = uMotion > 0.5 ? 0.055 * sin(uTime * 2.1) : 0.0;
    float pearl = 1.0 - smoothstep(0.30, 0.48, length(q + vKey.xy * 0.09));
    lit *= 1.0 - 0.38 * ringMask(d, 0.61, 0.115);
    lit = mix(lit, vColor, 0.28 * (1.0 - d));
    lit = mix(lit, mix(vColor, vec3(1.0), 0.84 + breath), pearl);
  }
  // 라이트에서는 채색 테두리 안에 빛을 가두고 다크에서는 외피의 얇은 초승달을 드러낸다.
  vec3 edge = mix(mix(vColor, vec3(1.0), 0.22 + facing * 0.56), vColor * 0.61, uLight);
  lit = mix(lit, edge, smoothstep(0.86, 0.98, d));
  float spec = shape == 0 ? 0.48 * gloss : 0.34 * gloss + 0.58 * glint;
  lit = mix(lit, vec3(1.0), spec * smoothstep(-0.65, 0.15, vKey.z));
  return vec4(lit, mask);
}

void main() {
  if (vAlpha <= 0.002) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = length(p);
  if (d > 1.0) discard;

  float angle = atan(p.y, p.x);
  int shape = int(vShape + 0.5);
  float R = shape == 1 ? ${CORE_NORM_R} : ${BODY_NORM_R};

  vec3 accCol = vec3(0.0);
  float accA = 0.0;

  // 헬퍼: premultiplied-like source-over 누적
  // 1) 배경 광환(다크) 또는 미세 접지 그림자(라이트)
  if (uLight < 0.5) {
    float isBig = (shape == 1 || shape == 2 || shape == 3) ? 1.0 : 0.0;
    float coronaK = shape == 1 ? 3.4 : (isBig > 0.5 ? 4.4 : 6.2);
    float corona = exp(-d * d * coronaK) * (1.0 - smoothstep(0.45, 1.0, d));
    float coronaA = corona * (shape == 1 ? 0.70 : isBig > 0.5 ? 0.46 : 0.18) * vAlpha;
    if (coronaA > 0.001) {
      accCol = vColor;
      accA = coronaA;
    }
  } else {
    // 라이트: 탁한 수채화 번짐 대신 선명한 접지 그림자 + 주요 허브의 맑은 틴트 링
    float shadowD = length(p + vKey.xy * 0.09 - vec2(0.0, 0.045));
    float shadow = (1.0 - smoothstep(R * 0.76, R * 1.31, shadowD)) * 0.27 * vAlpha;
    if (shadow > 0.001) {
      accCol = vec3(0.08, 0.11, 0.16);
      accA = shadow;
    }
    if (shape == 1 || shape == 2 || shape == 3) {
      float tintGlow = exp(-pow((d - R * 0.7) / 0.34, 2.0)) * smoothstep(1.0, 0.5, d) * 0.16 * vAlpha;
      accCol = mix(accCol, vColor, tintGlow / max(accA + tintGlow, 0.0001));
      accA = accA + tintGlow * (1.0 - accA);
    }
  }

  // 2) 본체 SDF (shape: 0=기억 구슬, 1=사령관 핵, 2=갈래 허브, 3=설명 마름모, 4=목표 중공 링, 5=+N 묶음)
  vec4 body = vec4(0.0);
  float diamondDist = (abs(p.x) + abs(p.y)) * 0.84;
  float diamondSize = R * 1.025;
  if (shape == 3) {
    // 설명: 45도 회전 각면 마름모 크리스탈(아바타 색과 무관하게 허브 구슬과 즉시 구별)
    float mask = smoothstep(diamondSize + 0.028, diamondSize - 0.022, diamondDist);
    float grad = clamp(0.5 - (p.x + p.y) * 0.72, 0.0, 1.0);
    float bevel = step(0.0, -(p.x + p.y)) * 0.12 + step(0.0, p.y - p.x) * 0.05;
    vec3 baseGem = mix(vColor * mix(0.70, 0.76, uLight), mix(vColor, vec3(1.0), mix(0.42, 0.34, uLight)), grad);
    baseGem = mix(baseGem, vec3(1.0), bevel * mix(0.65, 0.45, uLight));
    float edge = smoothstep(diamondSize - 0.085, diamondSize - 0.012, diamondDist) * mask;
    vec3 rimC = uLight > 0.5 ? vec3(1.0) : mix(vColor, vec3(1.0), 0.58);
    body = vec4(mix(baseGem, rimC, edge * 0.72), mask * 0.97);
  } else if (shape == 4) {
    // 목표: 얇고 정교한 중공 링 + 미세 중앙 핀(밀집 시 중심 시야를 막지 않게 절제)
    float outerDisc = smoothstep(R * 0.96 + 0.02, R * 0.96 - 0.02, d);
    float ring = ringMask(d, R * 0.86, 0.046);
    float pin = smoothstep(R * 0.23 + 0.02, R * 0.23 - 0.02, d);
    vec3 fillBg = mix(uStageRgb, vColor, 0.04);
    float strokeMask = clamp(ring + pin, 0.0, 1.0);
    body = vec4(mix(fillBg, vColor, strokeMask), outerDisc * 0.92);
  } else if (shape == 5) {
    // +N 묶음: 외곽 링 + 내부 공전 3점
    float ring = ringMask(d, R * 0.98, 0.062);
    float dots = 0.0;
    float rot = uMotion > 0.5 ? uTime * 0.4 : 0.0;
    for (int k = 0; k < 3; k++) {
      float ka = float(k) * 2.0943951 + rot;
      vec2 c = vec2(cos(ka), sin(ka)) * (R * 0.44);
      dots = max(dots, smoothstep(0.11, 0.06, length(p - c)));
    }
    float mask = clamp(ring + dots, 0.0, 1.0);
    body = vec4(mix(vColor, vec3(1.0), dots * 0.25), mask * 0.94);
  } else {
    // 0(기억·주제·출처), 1(사령관 핵), 2(갈래 허브)
    body = shadeBead(p / R, shape);
  }

  // 본체 합성
  float bodyA = body.a * vAlpha;
  if (bodyA > 0.001) {
    accCol = mix(accCol, body.rgb, bodyA / max(bodyA + accA * (1.0 - bodyA), 0.0001));
    accA = bodyA + accA * (1.0 - bodyA);
  }

  // 3) 핵·허브 구조 링 + 성도 나침반 눈금(A+B 핵심 정체성)
  if (shape == 1) {
    float innerRing = ringMask(d, R * 1.22, 0.020);
    float dashOuter = smoothstep(-0.14, 0.14, sin(angle * 12.0));
    float outerRing = ringMask(d, R * 1.51, 0.016) * dashOuter;
    // 4방위 미세 나침반 틱
    float axisAlign = 1.0 - smoothstep(0.008, 0.032, min(abs(p.x), abs(p.y)));
    float tickBand = smoothstep(R * 1.38, R * 1.43, d) * (1.0 - smoothstep(R * 1.82, R * 1.90, d));
    float ticks = axisAlign * tickBand * 0.55;
    float ringA = clamp(innerRing * 0.55 + outerRing * 0.26 + ticks * 0.45, 0.0, 1.0) * vAlpha;
    if (ringA > 0.001) {
      accCol = mix(accCol, vColor, ringA / max(ringA + accA * (1.0 - ringA), 0.0001));
      accA = ringA + accA * (1.0 - ringA);
    }
  } else if (shape == 2) {
    float collar = ringMask(d, R * 1.38, 0.028) * 0.48 * vAlpha;
    if (collar > 0.001) {
      accCol = mix(accCol, vColor, collar / max(collar + accA * (1.0 - collar), 0.0001));
      accA = collar + accA * (1.0 - collar);
    }
  } else if (shape == 3) {
    float dCollar = ringMask(diamondDist, diamondSize * 1.22, 0.024) * 0.52 * vAlpha;
    if (dCollar > 0.001) {
      accCol = mix(accCol, vColor, dCollar / max(dCollar + accA * (1.0 - dCollar), 0.0001));
      accA = dCollar + accA * (1.0 - dCollar);
    }
  }

  // 4) 상태 신호(카테고리 색과 완전 분리) — fresh: 회전 청록 아크, stale: 점선 호박 고리
  if (vFresh > 0.5 && shape != 1) {
    float shift = uMotion > 0.5 ? uTime * 0.9 : 0.0;
    float aRel = mod(angle - shift + 6.2831853, 6.2831853);
    float arc = smoothstep(0.0, 0.25, aRel) * (1.0 - smoothstep(3.6, 3.9, aRel));
    float freshR = shape == 3 ? R * 1.58 : R * 1.36;
    float fRing = ringMask(d, freshR, 0.038) * arc * mix(0.92, 0.85, uLight) * vAlpha;
    if (fRing > 0.001) {
      accCol = mix(accCol, uFreshRgb, fRing / max(fRing + accA * (1.0 - fRing), 0.0001));
      accA = fRing + accA * (1.0 - fRing);
    }
  }

  if (vStale > 0.5) {
    float dashes = smoothstep(-0.15, 0.15, sin(angle * 10.0));
    float sRing = ringMask(d, R * 1.48, 0.034) * dashes * 0.90 * vAlpha;
    if (sRing > 0.001) {
      accCol = mix(accCol, uStaleRgb, sRing / max(sRing + accA * (1.0 - sRing), 0.0001));
      accA = sRing + accA * (1.0 - sRing);
    }
  }

  // 5) 호버·선택 정밀 4분할 조준 레티클(성도 B 요소)
  if (vActive > 0.5) {
    float quadGap = smoothstep(0.18, 0.30, abs(sin(angle * 2.0)));
    float ret = ringMask(d, R * 1.76, 0.036) * quadGap * 0.94;
    if (ret > 0.001) {
      vec3 retCol = vActive > 1.5 ? uInkRgb : mix(vColor, uInkRgb, 0.45);
      accCol = mix(accCol, retCol, ret / max(ret + accA * (1.0 - ret), 0.0001));
      accA = ret + accA * (1.0 - ret);
    }
  }

  if (accA <= 0.003) discard;
  gl_FragColor = vec4(accCol, clamp(accA, 0.0, 1.0));
}`;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const IDENTITY = new Quaternion();
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

type Rgb = readonly [number, number, number];
type PaletteRgb = ReturnType<typeof mapPaletteToRgb>;

const Z_SPAN: Partial<Record<MapNode["kind"], number>> = {
  core: 0, branch: 45, description: 35, topic: 105,
  memory: 270, objective: 360,
};

function depthOf(node: MapNode): number {
  let h = 2166136261;
  for (let i = 0; i < node.id.length; i += 1) h = Math.imul(h ^ node.id.charCodeAt(i), 16777619);
  const u = ((h >>> 0) % 10007) / 10007 - 0.5;
  return u * (Z_SPAN[node.kind] ?? 130);
}

function radiusOf(node: MapNode, degree: number): number {
  switch (node.kind) {
    case "core": return 20;
    case "branch": return 10.5;
    case "description": return 11;
    case "topic": return 5.2;
    case "objective": return 4.4 + Math.min(2.6, degree * 0.32);
    case "memory": return 4.2 + Math.min(4.8, degree * 0.78);
  }
}

function shapeCodeOf(node: MapNode): number {
  switch (node.kind) {
    case "core": return 1;
    case "branch": return 2;
    case "description": return 3;
    case "objective": return 4;
    default: return 0;
  }
}

function paletteKeyOf(node: MapNode): keyof MapPalette {
  switch (node.kind) {
    case "core": return "core";
    case "description": return "description";
    case "objective": return "objective";
    case "branch": case "topic": case "memory":
      return node.branch === "person" || node.branch === "theater" || node.branch === "lessons" || node.branch === "crew"
        ? node.branch
        : "ink";
  }
}

function relativeLuminance(rgb: Rgb): number {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

interface EdgeRecord {
  readonly a: number;
  readonly b: number;
  readonly baseAlpha: number;
  readonly baseWidth: number;
  readonly kind: "tree" | "link" | "objective";
  readonly isTrunk: boolean;
  readonly isBranch: boolean;
}

class MapWebglRendererImpl implements MapWebglRenderer {
  private container: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private renderer: WebGLRenderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV_DEG, 1, 1, 20000);

  private backdropGeo = new BufferGeometry();
  private backdropMat: ShaderMaterial | null = null;
  private backdropMesh: Mesh | null = null;

  private guideGeo = new BufferGeometry();
  private guideMat: ShaderMaterial | null = null;
  private guideLines: LineSegments | null = null;

  private dustGeo = new BufferGeometry();
  private dustMat: ShaderMaterial | null = null;
  private dustPoints: Points | null = null;

  private ribbonGeo = new BufferGeometry();
  private ribbonMat: ShaderMaterial | null = null;
  private ribbonMesh: Mesh | null = null;

  private pointGeo = new BufferGeometry();
  private pointMat: ShaderMaterial | null = null;
  private points: Points | null = null;
  private sortedIndices: Uint32Array = new Uint32Array(0);
  private depthScratch: Float32Array = new Float32Array(0);
  private indexBuf: BufferAttribute | null = null;

  private model: PositionedMapModel | null = null;
  private rgb: PaletteRgb | null = null;
  private light = false;
  private signature = "";
  private ids: string[] = [];
  private index = new Map<string, number>();
  private nodes: MapNode[] = [];
  private crowd = 0;
  private wx = new Float32Array(0);
  private wy = new Float32Array(0);
  private bx = new Float32Array(0);
  private by = new Float32Array(0);
  private stretchX = 1;
  private stretchY = 1;
  private uploaded = { sx: NaN, sy: NaN, sz: NaN };
  private baseCenter = new Vector3();
  private wz = new Float32Array(0);
  private z0 = new Float32Array(0);
  private zScale = 1;
  private radius = new Float32Array(0);
  private size = new Float32Array(0);
  private degree = new Int32Array(0);
  private edgeList: EdgeRecord[] = [];
  private coreIndex = -1;
  private center = new Vector3();
  private extent = 400;

  private filter: ReadonlySet<string> | null = null;
  private selection: string | null = null;
  private hover: string | null = null;
  private focus: Uint8Array | null = null;
  private focusId: string | null = null;

  private width = 0;
  private height = 0;
  private pixelRatio = 1;
  private maxSpriteCss = MAX_SPRITE_CSS;
  private insets: MapFitInsets = DEFAULT_INSETS;
  private viewShiftX = 0;
  private viewShiftY = 0;
  private fitDist = 1200;
  private zoom = 1;
  private readonly orient = new Quaternion();
  private readonly pan = new Vector3();
  private tween: {
    t0: number;
    dur: number;
    orient0: Quaternion;
    orient1: Quaternion;
    zoom0: number;
    zoom1: number;
    pan0: Vector3;
    pan1: Vector3;
    focusId?: string;
  } | null = null;
  private drag: { id: number; x: number; y: number; active: boolean; pan: boolean } | null = null;

  private raf = 0;
  private dataDirty = true;
  private viewDirty = true;
  private depthDirty = true;
  private lastDraw = 0;
  private reducedMotion = false;
  private pulse = true;
  private disposed = false;
  private readonly tmp = new Vector3();
  private readonly viewListeners = new Set<() => void>();
  private lastView = "";
  private startTime = typeof performance !== "undefined" ? performance.now() : 0;

  private readonly onResize = () => this.resize();
  private readonly onContextLost = (event: Event) => { event.preventDefault(); };
  private readonly onContextRestored = () => { this.dataDirty = true; this.viewDirty = true; this.depthDirty = true; this.schedule(); };
  private readonly onContextMenu = (event: Event) => { event.preventDefault(); };
  private readonly onVisibility = () => {
    if (document.hidden) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else {
      this.viewDirty = true;
      this.schedule();
    }
  };
  private readonly onPointerDown = (event: PointerEvent) => {
    if ((event.button !== 0 && event.button !== 2) || this.drag) return;
    this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false, pan: event.button === 2 || event.shiftKey };
  };
  private readonly onPointerMove = (event: PointerEvent) => {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_THRESHOLD_PX) return;
      drag.active = true;
      this.tween = null;
      try { this.canvas?.setPointerCapture(event.pointerId); } catch { /* 캡처 실패는 끌기에 영향 없다 */ }
      if (this.canvas) this.canvas.style.cursor = "grabbing";
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.pan) {
      const perPx = (this.fitDist * this.zoom) / this.focalPx();
      const right = this.tmp.set(1, 0, 0).applyQuaternion(this.orient).multiplyScalar(-dx * perPx);
      this.pan.add(right);
      const up = this.tmp.set(0, 1, 0).applyQuaternion(this.orient).multiplyScalar(dy * perPx);
      this.pan.add(up);
      const limit = Math.max(this.extent * 1.6, 1);
      this.pan.set(clamp(this.pan.x, -limit, limit), clamp(this.pan.y, -limit, limit), clamp(this.pan.z, -limit, limit));
    } else {
      this.rotateBy(-dx * DRAG_RAD_PER_PX, -dy * DRAG_RAD_PER_PX);
      this.depthDirty = true;
    }
    this.viewDirty = true;
    this.schedule();
  };
  private readonly onPointerEnd = (event: PointerEvent) => {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    this.drag = null;
    if (drag.active && this.canvas) {
      this.canvas.style.cursor = "";
      try { this.canvas.releasePointerCapture(event.pointerId); } catch { /* 이미 풀렸다 */ }
    }
  };
  private readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.tween = null;
    if (!this.canvas || this.width <= 0 || this.height <= 0) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const prevZoom = this.zoom;
    const nextZoom = clamp(prevZoom * Math.exp(event.deltaY * unit * 0.0012), ZOOM_MIN, ZOOM_MAX);
    if (nextZoom === prevZoom) return;

    // 커서 기준 휠 줌 — 초점 평면에서 커서 아래 놓인 지점이 확대·축소 후에도 같은 화면 좌표에 머무른다.
    const rect = this.canvas.getBoundingClientRect();
    const mx = clamp(event.clientX - rect.left, 0, this.width);
    const my = clamp(event.clientY - rect.top, 0, this.height);
    const cx = this.width / 2 + this.viewShiftX;
    const cy = this.height / 2 + this.viewShiftY;
    const ox = mx - cx;
    const oy = my - cy;
    const f = this.focalPx();
    if (f > 0) {
      const scale = (this.fitDist * (prevZoom - nextZoom)) / f;
      const right = this.tmp.set(1, 0, 0).applyQuaternion(this.orient).multiplyScalar(ox * scale);
      this.pan.add(right);
      const up = this.tmp.set(0, 1, 0).applyQuaternion(this.orient).multiplyScalar(-oy * scale);
      this.pan.add(up);
      const limit = Math.max(this.extent * 1.6, 1);
      this.pan.set(clamp(this.pan.x, -limit, limit), clamp(this.pan.y, -limit, limit), clamp(this.pan.z, -limit, limit));
    }

    this.zoom = nextZoom;
    this.viewDirty = true;
    this.depthDirty = true;
    this.placeCamera();
    this.notifyView();
    this.schedule();
  };

  mount(container: HTMLElement, model: PositionedMapModel, palette: MapPalette): void {
    if (this.container) throw new Error("map-webgl: already mounted");
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", {
      alpha: true, antialias: true, depth: false, stencil: false, powerPreference: "high-performance",
    });
    if (!gl) throw new Error("map-webgl: webgl2 unavailable");
    try {
      const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true, premultipliedAlpha: true });
      this.renderer = renderer;
      this.canvas = canvas;
      this.container = container;
      this.pixelRatio = Math.min(typeof devicePixelRatio === "number" ? devicePixelRatio : 1, MAX_PIXEL_RATIO);
      this.reducedMotion = prefersReducedMotion();
      this.pulse = !this.reducedMotion;
      renderer.setPixelRatio(this.pixelRatio);
      renderer.setClearColor(0x000000, 0);

      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;";
      canvas.addEventListener("webglcontextlost", this.onContextLost);
      canvas.addEventListener("webglcontextrestored", this.onContextRestored);
      canvas.addEventListener("contextmenu", this.onContextMenu);
      canvas.addEventListener("pointerdown", this.onPointerDown);
      canvas.addEventListener("pointermove", this.onPointerMove);
      canvas.addEventListener("pointerup", this.onPointerEnd);
      canvas.addEventListener("pointercancel", this.onPointerEnd);
      canvas.addEventListener("wheel", this.onWheel, { passive: false });
      document.addEventListener("visibilitychange", this.onVisibility);
      container.append(canvas);

      this.buildMaterials(renderer);
      this.applyModel(model, palette, true);
      this.resize();
      this.resizeObserver = new ResizeObserver(this.onResize);
      this.resizeObserver.observe(container);
      this.schedule();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  update(model: PositionedMapModel, palette: MapPalette): void {
    if (!this.renderer || this.disposed) return;
    this.applyModel(model, palette, false);
    this.schedule();
  }

  setSelection(id: string | null): void {
    if (this.selection === id) return;
    this.selection = id;
    this.depthDirty = true;
    if (this.hover !== null && this.hover !== id) this.hover = null;
    this.updateFocus();
    this.dataDirty = true;
    this.schedule();
  }

  setHover(id: string | null): void {
    if (this.hover === id) return;
    this.hover = id;
    this.updateFocus();
    this.dataDirty = true;
    this.schedule();
  }

  setFilter(visible: ReadonlySet<string>): void {
    this.filter = visible;
    this.updateFocus();
    this.dataDirty = true;
    this.schedule();
  }

  setFitInsets(insets: MapFitInsets): void {
    const current = this.insets;
    if (
      insets.top === current.top
      && insets.right === current.right
      && insets.bottom === current.bottom
      && insets.left === current.left
    ) return;
    this.insets = { top: insets.top, right: insets.right, bottom: insets.bottom, left: insets.left };
    this.resize(true);
    this.schedule();
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    this.pulse = !reduced;
    if (reduced && this.tween) {
      this.orient.copy(this.tween.orient1);
      this.zoom = this.tween.zoom1;
      const focusIdx = this.tween.focusId !== undefined ? this.index.get(this.tween.focusId) : undefined;
      if (focusIdx !== undefined) {
        this.pan.set(this.wx[focusIdx]! - this.center.x, this.wy[focusIdx]! - this.center.y, this.wz[focusIdx]!);
      } else {
        this.pan.copy(this.tween.pan1);
      }
      this.tween = null;
      this.depthDirty = true;
    }
    this.viewDirty = true;
    this.placeCamera();
    this.notifyView();
    this.schedule();
  }

  pick(x: number, y: number): string | null {
    if (!this.renderer || this.width === 0) return null;
    this.camera.updateMatrixWorld();
    let best: string | null = null;
    let bestScore = Infinity;
    for (let i = 0; i < this.ids.length; i += 1) {
      const projected = this.screenOf(i);
      if (!projected) continue;
      const bodyRadius = this.visibleRadiusPx(i, projected.depth);
      const hitRadius = this.nodes[i]?.kind === "description" ? bodyRadius * DESCRIPTION_DIAMOND_TIP : bodyRadius;
      const hit = Math.max(hitRadius + 2, MIN_HIT_PX);
      const distance = Math.hypot(projected.x - x, projected.y - y);
      if (distance > hit) continue;
      const score = distance + hitRadius * 0.001;
      if (score < bestScore) { bestScore = score; best = this.ids[i]!; }
    }
    return best;
  }

  project(id: string): MapProjectedNode | null {
    const i = this.index.get(id);
    if (i === undefined || !this.renderer) return null;
    this.camera.updateMatrixWorld();
    const v = this.tmp.set(this.wx[i]!, this.wy[i]!, this.wz[i]!).applyMatrix4(this.camera.matrixWorldInverse);
    const depth = -v.z;
    v.applyMatrix4(this.camera.projectionMatrix);
    const x = (v.x + 1) / 2 * this.width;
    const y = (1 - v.y) / 2 * this.height;
    const shown = this.isVisible(id);
    const inside = depth > this.camera.near && x >= 0 && x <= this.width && y >= 0 && y <= this.height;
    const radius = depth > this.camera.near && shown ? this.visibleRadiusPx(i, depth) : 0;
    return { x, y, radius, visible: inside && shown };
  }

  getZoom(): number {
    return this.zoom > 0 ? 1 / this.zoom : 1;
  }

  fit(): void {
    if (!this.renderer) return;
    if (this.reducedMotion) {
      this.orient.identity();
      this.zoom = 1;
      this.pan.set(0, 0, 0);
      this.tween = null;
      this.viewDirty = true;
      this.depthDirty = true;
      this.placeCamera();
      this.notifyView();
    } else {
      this.tween = {
        t0: performance.now(),
        dur: FIT_TWEEN_MS,
        orient0: this.orient.clone(),
        orient1: IDENTITY.clone(),
        zoom0: this.zoom,
        zoom1: 1,
        pan0: this.pan.clone(),
        pan1: new Vector3(0, 0, 0),
      };
      this.placeCamera();
    }
    this.schedule();
  }

  focusNode(id: string): void {
    if (!this.renderer) return;
    const i = this.index.get(id);
    if (i === undefined || !this.isVisible(id)) return;
    const targetPan = new Vector3(this.wx[i]! - this.center.x, this.wy[i]! - this.center.y, this.wz[i]!);
    const targetZoom = Math.min(this.zoom, 1);
    if (this.reducedMotion) {
      this.zoom = targetZoom;
      this.pan.copy(targetPan);
      this.tween = null;
      this.viewDirty = true;
      this.depthDirty = true;
      this.placeCamera();
      this.notifyView();
    } else {
      this.tween = {
        t0: performance.now(),
        dur: FOCUS_TWEEN_MS,
        orient0: this.orient.clone(),
        orient1: this.orient.clone(),
        zoom0: this.zoom,
        zoom1: targetZoom,
        pan0: this.pan.clone(),
        pan1: targetPan,
        focusId: id,
      };
    }
    this.schedule();
  }

  onViewChange(listener: () => void): () => void {
    this.viewListeners.add(listener);
    return () => { this.viewListeners.delete(listener); };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.viewListeners.clear();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    document.removeEventListener("visibilitychange", this.onVisibility);
    const canvas = this.canvas;
    if (canvas) {
      canvas.removeEventListener("webglcontextlost", this.onContextLost);
      canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
      canvas.removeEventListener("contextmenu", this.onContextMenu);
      canvas.removeEventListener("pointerdown", this.onPointerDown);
      canvas.removeEventListener("pointermove", this.onPointerMove);
      canvas.removeEventListener("pointerup", this.onPointerEnd);
      canvas.removeEventListener("pointercancel", this.onPointerEnd);
      canvas.removeEventListener("wheel", this.onWheel);
    }
    this.drag = null;
    this.backdropGeo.dispose();
    this.backdropMat?.dispose();
    this.guideGeo.dispose();
    this.guideMat?.dispose();
    this.dustGeo.dispose();
    this.dustMat?.dispose();
    this.ribbonGeo.dispose();
    this.ribbonMat?.dispose();
    this.pointGeo.dispose();
    this.pointMat?.dispose();
    const renderer = this.renderer;
    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss();
    }
    canvas?.remove();
    this.renderer = null;
    this.canvas = null;
    this.container = null;
    this.model = null;
    this.filter = null;
  }

  // ── 머티리얼 & 모델 ──────────────────────────────────────────────────────────

  private buildMaterials(renderer: WebGLRenderer): void {
    const maxPoint = (renderer.getContext().getParameter(renderer.getContext().ALIASED_POINT_SIZE_RANGE) as Float32Array)[1] ?? 64;
    this.maxSpriteCss = Math.min(MAX_SPRITE_CSS, maxPoint / this.pixelRatio);
    this.backdropMat = new ShaderMaterial({
      uniforms: {
        uRadius: { value: 420 },
        uLight: { value: 0 },
        uFocusDim: { value: 0 },
        uTime: { value: 0 },
        uMotion: { value: 1 },
        uCoreRgb: { value: new Vector3(0.55, 0.83, 0.81) },
        uBranchRgb: { value: SECTOR_BRANCHES.map(() => new Vector3()) },
        uBranchDir: { value: SECTOR_BRANCHES.map(() => new Vector2()) },
      },
      vertexShader: BACKDROP_PLANE_VERTEX,
      fragmentShader: BACKDROP_PLANE_FRAGMENT,
      transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, blending: NormalBlending,
    });
    this.guideMat = new ShaderMaterial({
      uniforms: {
        uColor: { value: new Vector3(0.5, 0.54, 0.6) },
        uFocusDim: { value: 0 },
      },
      vertexShader: GUIDE_VERTEX,
      fragmentShader: GUIDE_FRAGMENT,
      transparent: true, depthTest: false, depthWrite: false, blending: NormalBlending,
    });
    this.dustMat = new ShaderMaterial({
      uniforms: {
        uColor: { value: new Vector3(0.84, 0.90, 0.96) },
        uLight: { value: 0 },
        uPixelRatio: { value: this.pixelRatio },
        uFocus: { value: this.fitDist },
        uTime: { value: 0 },
        uMotion: { value: 1 },
      },
      vertexShader: DUST_VERTEX,
      fragmentShader: DUST_FRAGMENT,
      transparent: true, depthTest: false, depthWrite: false, blending: NormalBlending,
    });
    this.ribbonMat = new ShaderMaterial({
      uniforms: {
        uResolution: { value: new Vector2(800, 600) },
        uFocus: { value: this.fitDist },
        uRange: { value: this.focusRange() },
        uTime: { value: 0 },
        uMotion: { value: 1 },
        uLight: { value: 0 },
        uFreshRgb: { value: new Vector3(0.47, 0.79, 0.83) },
      },
      vertexShader: RIBBON_VERTEX,
      fragmentShader: RIBBON_FRAGMENT,
      transparent: true, depthTest: false, depthWrite: false, side: DoubleSide, blending: NormalBlending,
    });
    this.pointMat = new ShaderMaterial({
      uniforms: {
        uScale: { value: 1 },
        uFocus: { value: 1200 },
        uRange: { value: 360 },
        uLight: { value: 0 },
        uTime: { value: 0 },
        uMotion: { value: 1 },
        uFreshRgb: { value: new Vector3(0.47, 0.79, 0.83) },
        uStaleRgb: { value: new Vector3(0.86, 0.70, 0.36) },
        uInkRgb: { value: new Vector3(0.95, 0.95, 0.95) },
        uStageRgb: { value: new Vector3(0.08, 0.09, 0.11) },
      },
      vertexShader: POINT_VERTEX,
      fragmentShader: POINT_FRAGMENT,
      transparent: true, depthTest: false, depthWrite: false, blending: NormalBlending,
    });
  }

  private applyModel(model: PositionedMapModel, palette: MapPalette, first: boolean): void {
    const previous = this.model;
    this.model = model;
    this.rgb = mapPaletteToRgb(palette);
    const light = relativeLuminance(this.rgb.ink) < 0.45;
    if (light !== this.light || first) this.light = light;
    if (!previous || previous.graph !== model.graph || previous.layout !== model.layout) this.rebuild(model);
    this.dataDirty = true;
    this.depthDirty = true;
  }

  private rebuild(model: PositionedMapModel): void {
    const { graph, layout } = model;
    const nodes = graph.nodes.filter((node) => layout.positions.has(node.id));
    this.nodes = nodes;
    this.ids = nodes.map((node) => node.id);
    this.index = new Map(this.ids.map((id, i) => [id, i] as const));
    const n = nodes.length;
    this.crowd = clamp((n - CROWD_FROM) / (CROWD_TO - CROWD_FROM), 0, 1);
    this.wx = new Float32Array(n);
    this.wy = new Float32Array(n);
    this.bx = new Float32Array(n);
    this.by = new Float32Array(n);
    this.wz = new Float32Array(n);
    this.z0 = new Float32Array(n);
    this.radius = new Float32Array(n);
    this.size = new Float32Array(n);
    this.degree = new Int32Array(n);
    this.coreIndex = nodes.findIndex((node) => node.kind === "core");
    nodes.forEach((node, i) => {
      const p = layout.positions.get(node.id)!;
      this.bx[i] = p.x * WORLD_SCALE;
      this.by[i] = -p.y * WORLD_SCALE;
      this.z0[i] = depthOf(node);
      this.wz[i] = this.z0[i]! * this.zScale;
    });

    this.edgeList = [];
    for (const edge of graph.edges) {
      const a = this.index.get(edge.from);
      const b = this.index.get(edge.to);
      if (a === undefined || b === undefined) continue;
      this.degree[a]! += 1;
      this.degree[b]! += 1;
      const isTrunk = nodes[a]!.kind === "core";
      const isBranch = nodes[b]!.kind === "topic";
      let baseAlpha = 0.28;
      let baseWidth = 0.9;
      if (edge.kind === "link") { baseAlpha = lerp(0.50, 0.21, this.crowd); baseWidth = lerp(1.3, 0.91, this.crowd); }
      else if (edge.kind === "objective") { baseAlpha = lerp(0.18, 0.12, this.crowd); baseWidth = 0.9; }
      else if (isTrunk) { baseAlpha = 0.86; baseWidth = 3.1; }
      else if (isBranch) { baseAlpha = 0.55; baseWidth = 1.3; }
      this.edgeList.push({ a, b, baseAlpha, baseWidth, kind: edge.kind, isTrunk, isBranch });
    }
    nodes.forEach((node, i) => {
      this.radius[i] = radiusOf(node, this.degree[i]!);
      this.size[i] = this.baseSize(i);
    });
    const { minX, maxX, minY, maxY } = layout.bounds;
    this.baseCenter.set(((minX + maxX) / 2) * WORLD_SCALE, -((minY + maxY) / 2) * WORLD_SCALE, 0);
    this.applyShape(this.stretchX, this.stretchY, this.zScale, false);

    // 1) Point geometry (depth-sorted index buffer)
    const dynamic = (array: Float32Array, itemSize: number) => new BufferAttribute(array, itemSize).setUsage(DynamicDrawUsage);
    const pointGeo = new BufferGeometry();
    const position = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) { position[i * 3] = this.wx[i]!; position[i * 3 + 1] = this.wy[i]!; position[i * 3 + 2] = this.wz[i]!; }
    pointGeo.setAttribute("position", new BufferAttribute(position, 3));
    pointGeo.setAttribute("aColor", dynamic(new Float32Array(n * 3), 3));
    pointGeo.setAttribute("aSize", dynamic(new Float32Array(n), 1));
    pointGeo.setAttribute("aAlpha", dynamic(new Float32Array(n), 1));
    const shape = new Float32Array(n);
    const maxPx = new Float32Array(n);
    nodes.forEach((node, i) => {
      shape[i] = shapeCodeOf(node);
      maxPx[i] = spriteLimit(node.kind, this.maxSpriteCss) * this.pixelRatio;
    });
    pointGeo.setAttribute("aShape", new BufferAttribute(shape, 1));
    pointGeo.setAttribute("aMaxPx", new BufferAttribute(maxPx, 1));
    pointGeo.setAttribute("aFresh", dynamic(new Float32Array(n), 1));
    pointGeo.setAttribute("aStale", dynamic(new Float32Array(n), 1));
    pointGeo.setAttribute("aActive", dynamic(new Float32Array(n), 1));
    this.sortedIndices = new Uint32Array(n);
    this.depthScratch = new Float32Array(n);
    for (let i = 0; i < n; i += 1) this.sortedIndices[i] = i;
    this.indexBuf = new BufferAttribute(this.sortedIndices, 1).setUsage(DynamicDrawUsage);
    pointGeo.setIndex(this.indexBuf);

    // 2) Curved synaptic ribbon geometry (1 draw call for every edge)
    const m = this.edgeList.length;
    const vertsPerEdge = (EDGE_SEGMENTS + 1) * 2;
    const trisPerEdge = EDGE_SEGMENTS * 6;
    const totalVerts = m * vertsPerEdge;
    const ribbonGeo = new BufferGeometry();
    ribbonGeo.setAttribute("position", dynamic(new Float32Array(totalVerts * 3), 3));
    ribbonGeo.setAttribute("aTangent", dynamic(new Float32Array(totalVerts * 3), 3));
    const rSide = new Float32Array(totalVerts);
    const rU = new Float32Array(totalVerts);
    const rPhase = new Float32Array(totalVerts);
    const rDash = new Float32Array(totalVerts);
    const rTrunk = new Float32Array(totalVerts);
    for (let e = 0; e < m; e += 1) {
      const edge = this.edgeList[e]!;
      const dash = edge.kind === "objective" ? 1 : 0;
      const phase = ((e * 0.371) % 1);
      const vBase = e * vertsPerEdge;
      if (edge.isTrunk) rTrunk.fill(1, vBase, vBase + vertsPerEdge);
      for (let s = 0; s <= EDGE_SEGMENTS; s += 1) {
        const u = s / EDGE_SEGMENTS;
        const v0 = vBase + s * 2;
        rSide[v0] = -1; rSide[v0 + 1] = 1;
        rU[v0] = u; rU[v0 + 1] = u;
        rPhase[v0] = phase; rPhase[v0 + 1] = phase;
        rDash[v0] = dash; rDash[v0 + 1] = dash;
      }
    }
    ribbonGeo.setAttribute("aSide", new BufferAttribute(rSide, 1));
    ribbonGeo.setAttribute("aU", new BufferAttribute(rU, 1));
    ribbonGeo.setAttribute("aDist", dynamic(new Float32Array(totalVerts), 1));
    ribbonGeo.setAttribute("aWidth", dynamic(new Float32Array(totalVerts), 1));
    ribbonGeo.setAttribute("aAlpha", dynamic(new Float32Array(totalVerts), 1));
    ribbonGeo.setAttribute("aDash", new BufferAttribute(rDash, 1));
    ribbonGeo.setAttribute("aTrunk", new BufferAttribute(rTrunk, 1));
    ribbonGeo.setAttribute("aPulse", dynamic(new Float32Array(totalVerts), 1));
    ribbonGeo.setAttribute("aPhase", new BufferAttribute(rPhase, 1));
    ribbonGeo.setAttribute("aColorA", dynamic(new Float32Array(totalVerts * 3), 3));
    ribbonGeo.setAttribute("aColorB", dynamic(new Float32Array(totalVerts * 3), 3));

    const rIdx = new Uint32Array(m * trisPerEdge);
    for (let e = 0; e < m; e += 1) {
      const vBase = e * vertsPerEdge;
      const iBase = e * trisPerEdge;
      for (let s = 0; s < EDGE_SEGMENTS; s += 1) {
        const a = vBase + s * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        const o = iBase + s * 6;
        rIdx[o] = a; rIdx[o + 1] = b; rIdx[o + 2] = c;
        rIdx[o + 3] = b; rIdx[o + 4] = d; rIdx[o + 5] = c;
      }
    }
    ribbonGeo.setIndex(new BufferAttribute(rIdx, 1));

    // Swap scene meshes
    if (this.points) this.scene.remove(this.points);
    if (this.ribbonMesh) this.scene.remove(this.ribbonMesh);
    this.pointGeo.dispose();
    this.ribbonGeo.dispose();
    this.pointGeo = pointGeo;
    this.ribbonGeo = ribbonGeo;
    this.ribbonMesh = new Mesh(ribbonGeo, this.ribbonMat!);
    this.points = new Points(pointGeo, this.pointMat!);
    this.ribbonMesh.frustumCulled = false;
    this.points.frustumCulled = false;
    this.ribbonMesh.renderOrder = 2;
    this.points.renderOrder = 3;
    this.scene.add(this.ribbonMesh, this.points);
    this.uploaded = { sx: NaN, sy: NaN, sz: NaN };

    this.updateFocus();
    const signature = this.ids.join("\n");
    if (signature !== this.signature) {
      this.signature = signature;
      this.orient.identity(); this.zoom = 1; this.pan.set(0, 0, 0); this.tween = null;
    }
    this.computeFit();
    this.rebuildSpatialGuides();
  }

  /** Layer 0 (성도 극좌표 눈금 · 갈래별 성운 · 다크 심도 성진)을 현재 extent 기준으로 생성. */
  private rebuildSpatialGuides(): void {
    const coreX = this.coreIndex >= 0 ? this.wx[this.coreIndex]! : this.center.x;
    const coreY = this.coreIndex >= 0 ? this.wy[this.coreIndex]! : this.center.y;
    const guideR = Math.max(180, this.extent * 1.02);

    // 1) Sector + core aura plane at z = -4
    const half = guideR * 1.3;
    const planePos = new Float32Array([
      -half, -half, 0, half, -half, 0, half, half, 0,
      -half, -half, 0, half, half, 0, -half, half, 0,
    ]);
    const backdropGeo = new BufferGeometry();
    backdropGeo.setAttribute("position", new BufferAttribute(planePos, 3));
    if (this.backdropMesh) this.scene.remove(this.backdropMesh);
    this.backdropGeo.dispose();
    this.backdropGeo = backdropGeo;
    this.backdropMesh = new Mesh(backdropGeo, this.backdropMat!);
    this.backdropMesh.position.set(coreX, coreY, -4);
    this.backdropMesh.frustumCulled = false;
    this.backdropMesh.renderOrder = 0;
    this.scene.add(this.backdropMesh);
    if (this.backdropMat) this.backdropMat.uniforms.uRadius!.value = guideR;

    // 2) Calibrated polar rings + 36 compass ticks + subtle crosshairs
    const segPos: number[] = [];
    const segAlpha: number[] = [];
    const pushSeg = (x0: number, y0: number, x1: number, y1: number, a: number) => {
      segPos.push(x0, y0, -2, x1, y1, -2);
      segAlpha.push(a, a);
    };
    const ringSpecs = [
      { frac: 0.32, steps: 72, dashed: false, alpha: 0.14 },
      { frac: 0.64, steps: 96, dashed: true, alpha: 0.13 },
      { frac: 0.94, steps: 120, dashed: false, alpha: 0.20 },
    ];
    for (const ring of ringSpecs) {
      const rr = guideR * ring.frac;
      for (let i = 0; i < ring.steps; i += 1) {
        if (ring.dashed && i % 2 === 1) continue;
        const a0 = (i / ring.steps) * Math.PI * 2;
        const a1 = ((i + 1) / ring.steps) * Math.PI * 2;
        pushSeg(
          coreX + Math.cos(a0) * rr, coreY + Math.sin(a0) * rr,
          coreX + Math.cos(a1) * rr, coreY + Math.sin(a1) * rr,
          ring.alpha,
        );
      }
    }
    // 36 compass ticks along outer calibrated ring
    const tickOuter = guideR * 0.965;
    for (let i = 0; i < 36; i += 1) {
      const a = (i / 36) * Math.PI * 2;
      const major = i % 3 === 0;
      const rIn = guideR * (major ? 0.90 : 0.922);
      pushSeg(
        coreX + Math.cos(a) * rIn, coreY + Math.sin(a) * rIn,
        coreX + Math.cos(a) * tickOuter, coreY + Math.sin(a) * tickOuter,
        major ? 0.28 : 0.15,
      );
    }
    // Delicate orthogonal crosshairs
    const axisSpan = guideR * 1.04;
    pushSeg(coreX - axisSpan, coreY, coreX + axisSpan, coreY, 0.085);
    pushSeg(coreX, coreY - axisSpan, coreX, coreY + axisSpan, 0.085);

    const guideGeo = new BufferGeometry();
    guideGeo.setAttribute("position", new BufferAttribute(new Float32Array(segPos), 3));
    guideGeo.setAttribute("aAlpha", new BufferAttribute(new Float32Array(segAlpha), 1));
    if (this.guideLines) this.scene.remove(this.guideLines);
    this.guideGeo.dispose();
    this.guideGeo = guideGeo;
    this.guideLines = new LineSegments(guideGeo, this.guideMat!);
    this.guideLines.frustumCulled = false;
    this.guideLines.renderOrder = 1;
    this.scene.add(this.guideLines);

    // 3) Subtle 3D dust cloud for dark parallax
    const dustCount = 64;
    const rand = rng32(20261121);
    const dustPos = new Float32Array(dustCount * 3);
    const dustPhase = new Float32Array(dustCount);
    const dustSize = new Float32Array(dustCount);
    // 맞춤 화면 전체에 별을 흩고 깊이를 두 층으로 나눠 끌 때 시차를 만든다.
    const focal = Math.max(1, this.focalPx());
    for (let i = 0; i < dustCount; i += 1) {
      const near = i % 3 === 0;
      const z = this.fitDist * (near ? 0.06 + 0.14 * rand() : -0.16 - 0.24 * rand());
      const scale = (this.fitDist - z) / focal;
      dustPos[i * 3] = this.center.x + ((rand() - 0.5) * this.width - this.viewShiftX) * scale;
      dustPos[i * 3 + 1] = this.center.y + ((rand() - 0.5) * this.height + this.viewShiftY) * scale;
      dustPos[i * 3 + 2] = z;
      dustPhase[i] = rand() * Math.PI * 2;
      dustSize[i] = near ? 2.4 + rand() * 1.4 : 1.7 + rand() * 1.2;
    }
    const dustGeo = new BufferGeometry();
    dustGeo.setAttribute("position", new BufferAttribute(dustPos, 3));
    dustGeo.setAttribute("aPhase", new BufferAttribute(dustPhase, 1));
    dustGeo.setAttribute("aSize", new BufferAttribute(dustSize, 1));
    if (this.dustPoints) this.scene.remove(this.dustPoints);
    this.dustGeo.dispose();
    this.dustGeo = dustGeo;
    this.dustPoints = new Points(dustGeo, this.dustMat!);
    this.dustPoints.frustumCulled = false;
    this.dustPoints.renderOrder = 1;
    this.scene.add(this.dustPoints);
  }

  private updateFocus(): void {
    const hover = this.hover !== null && this.isVisible(this.hover) ? this.hover : null;
    const selection = this.selection !== null && this.isVisible(this.selection) ? this.selection : null;
    const id = hover ?? selection;
    const i = id !== null ? this.index.get(id) : undefined;
    if (i === undefined || id === null) { this.focus = null; this.focusId = null; return; }
    this.focusId = id;
    const flags = new Uint8Array(this.nodes.length);
    flags[i] = 1;
    for (const other of this.model?.graph.adjacent.get(id) ?? []) {
      const j = this.index.get(other);
      if (j !== undefined) flags[j] = 1;
    }
    this.focus = flags;
  }

  private isVisible(id: string): boolean {
    return this.filter === null || this.filter.has(id) || id === "core";
  }

  // ── 크기·카메라 ────────────────────────────────────────────────────────────

  private focalPx(): number {
    return (this.height / 2) / Math.tan((FOV_DEG * Math.PI) / 360);
  }

  private resize(force = false): void {
    const container = this.container;
    const renderer = this.renderer;
    if (!container || !renderer) return;
    const w = Math.max(1, Math.round(container.clientWidth));
    const h = Math.max(1, Math.round(container.clientHeight));
    if (!force && w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    if (this.ribbonMat) (this.ribbonMat.uniforms.uResolution!.value as Vector2).set(w, h);
    this.computeFit();
    this.rebuildSpatialGuides();
    this.dataDirty = true;
    this.viewDirty = true;
    this.depthDirty = true;
    this.schedule();
  }

  private computeFit(): void {
    const { width, height } = this;
    if (width === 0 || height === 0 || this.nodes.length === 0) return;
    // 중심(viewOffset·focusNode)은 패널·상단 바를 뺀 정확한 가용 영역을 보존한다.
    // 좁은 화면에서 fit이 그래프를 과도하게 축소하지 않도록 배율 계산 폭·높이에는 완만한 하한을 둔다.
    const insets = clampMapInsets(this.insets, width, height);
    const availW = Math.max(40, width - insets.left - insets.right);
    const availH = Math.max(40, height - insets.top - insets.bottom);
    // 좁은 인스펙터 옆에서도 갈래의 선택 고리까지 실제 여백 안으로 맞춘다.
    // 점이 밀집하면 최소 폭을 점차 복원해 이웃 기억의 중심 간격을 확보한다.
    const crowd = this.crowd;
    const minW = Math.min(width, Math.max(220, width * 0.45));
    const fitW = lerp(availW, Math.max(availW, minW), crowd);
    const fitH = Math.max(availH, Math.min(height, Math.max(220, height * 0.45)));
    const f = this.focalPx();
    let halfW = 1;
    let halfH = 1;
    for (let i = 0; i < this.nodes.length; i += 1) {
      halfW = Math.max(halfW, Math.abs(this.bx[i]! - this.baseCenter.x) + this.radius[i]!);
      halfH = Math.max(halfH, Math.abs(this.by[i]! - this.baseCenter.y) + this.radius[i]!);
    }
    const want = fitW / fitH / (halfW / halfH);
    const sx = want > 1 ? Math.min(want, STRETCH_MAX) : 1;
    // 오른쪽 패널로 최소 폭의 1/4까지 부족해질수록 남는 높이에 갈래와 선택 고리를 펼친다.
    const squeeze = insets.right > insets.left ? clamp((minW - availW) / (minW * 0.25), 0, 1) : 0;
    const maxY = lerp(STRETCH_Y_MAX, 2.10, squeeze);
    const sy = want < 1 ? Math.min(1 / want, maxY) : 1;
    this.applyShape(sx, sy, this.zScale, false);
    let reach = 1;
    let flat = 1;
    for (let i = 0; i < this.nodes.length; i += 1) {
      const dx = (Math.abs(this.wx[i]! - this.center.x) + this.radius[i]!) * FIT_MARGIN;
      const dy = (Math.abs(this.wy[i]! - this.center.y) + this.radius[i]!) * FIT_MARGIN;
      reach = Math.max(reach, Math.hypot(dx, dy));
      flat = Math.max(flat, (dx * f) / (fitW / 2), (dy * f) / (fitH / 2));
    }
    const refDist = reach / Math.tan((FOV_DEG * Math.PI) / 360);
    this.applyShape(sx, sy, clamp(flat / refDist, 1, Z_SCALE_MAX), true);
    let dist = 1;
    let extent = 1;
    for (let i = 0; i < this.nodes.length; i += 1) {
      const rim = this.radius[i]!;
      const dx = (Math.abs(this.wx[i]! - this.center.x) + rim) * FIT_MARGIN;
      const dy = (Math.abs(this.wy[i]! - this.center.y) + rim) * FIT_MARGIN;
      extent = Math.max(extent, dx, dy);
      dist = Math.max(dist, this.wz[i]! + (dx * f) / (fitW / 2), this.wz[i]! + (dy * f) / (fitH / 2));
    }
    this.fitDist = dist;
    this.extent = extent;
    const shiftX = (insets.left - insets.right) / 2;
    const shiftY = (insets.top - insets.bottom) / 2;
    if (Math.abs(shiftX) < 0.5 && Math.abs(shiftY) < 0.5) {
      this.viewShiftX = 0;
      this.viewShiftY = 0;
      this.camera.clearViewOffset();
    } else {
      this.viewShiftX = shiftX;
      this.viewShiftY = shiftY;
      this.camera.setViewOffset(width, height, -shiftX, -shiftY, width, height);
    }
    this.camera.updateProjectionMatrix();
    this.placeCamera();
  }

  private applyShape(sx: number, sy: number, sz: number, upload: boolean): void {
    this.stretchX = sx;
    this.stretchY = sy;
    this.zScale = sz;
    this.center.set(this.baseCenter.x, this.baseCenter.y, 0);
    const n = this.wx.length;
    for (let i = 0; i < n; i += 1) {
      this.wx[i] = this.baseCenter.x + (this.bx[i]! - this.baseCenter.x) * sx;
      this.wy[i] = this.baseCenter.y + (this.by[i]! - this.baseCenter.y) * sy;
      this.wz[i] = this.z0[i]! * sz;
    }
    if (!upload) return;
    const up = this.uploaded;
    if (Math.abs(sx - up.sx) < 1e-3 && Math.abs(sy - up.sy) < 1e-3 && Math.abs(sz - up.sz) < 1e-3) return;
    this.uploaded = { sx, sy, sz };

    const position = this.pointGeo.getAttribute("position") as BufferAttribute | undefined;
    if (position) {
      for (let i = 0; i < n; i += 1) position.setXYZ(i, this.wx[i]!, this.wy[i]!, this.wz[i]!);
      position.needsUpdate = true;
    }
    this.uploadRibbonGeometry();
    this.depthDirty = true;
  }

  /** 모든 엣지의 2차 베지에 곡선 정점·접선·누적 거리를 업로드한다. */
  private uploadRibbonGeometry(): void {
    const posAttr = this.ribbonGeo.getAttribute("position") as BufferAttribute | undefined;
    const tanAttr = this.ribbonGeo.getAttribute("aTangent") as BufferAttribute | undefined;
    const distAttr = this.ribbonGeo.getAttribute("aDist") as BufferAttribute | undefined;
    if (!posAttr || !tanAttr || !distAttr) return;

    const coreX = this.coreIndex >= 0 ? this.wx[this.coreIndex]! : this.center.x;
    const coreY = this.coreIndex >= 0 ? this.wy[this.coreIndex]! : this.center.y;
    const vertsPerEdge = (EDGE_SEGMENTS + 1) * 2;

    for (let e = 0; e < this.edgeList.length; e += 1) {
      const edge = this.edgeList[e]!;
      const x0 = this.wx[edge.a]!, y0 = this.wy[edge.a]!, z0 = this.wz[edge.a]!;
      const x1 = this.wx[edge.b]!, y1 = this.wy[edge.b]!, z1 = this.wz[edge.b]!;
      const mx = (x0 + x1) * 0.5;
      const my = (y0 + y1) * 0.5;
      const mz = (z0 + z1) * 0.5;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const dir = (e % 2 === 0) ? 1 : -1;

      let cx = mx;
      let cy = my;
      let cz = mz;
      if (edge.kind === "link") {
        const bend = Math.min(82, len * 0.22) * dir;
        cx = mx + nx * bend;
        cy = my + ny * bend;
        cz = mz + Math.min(95, len * 0.2);
      } else if (edge.isTrunk) {
        const bend = Math.min(28, len * 0.10) * dir;
        cx = mx + nx * bend;
        cy = my + ny * bend;
      } else if (edge.kind === "objective") {
        const bend = Math.min(24, len * 0.06) * dir;
        cx = mx + nx * bend;
        cy = my + ny * bend;
      } else {
        cx = mx + (coreX - mx) * 0.12 + nx * 9 * dir;
        cy = my + (coreY - my) * 0.12 + ny * 9 * dir;
      }

      const vBase = e * vertsPerEdge;
      let prevX = x0;
      let prevY = y0;
      let prevZ = z0;
      let cumDist = 0;
      for (let s = 0; s <= EDGE_SEGMENTS; s += 1) {
        const u = s / EDGE_SEGMENTS;
        const iu = 1 - u;
        const px = iu * iu * x0 + 2 * iu * u * cx + u * u * x1;
        const py = iu * iu * y0 + 2 * iu * u * cy + u * u * y1;
        const pz = iu * iu * z0 + 2 * iu * u * cz + u * u * z1;
        const tx = 2 * iu * (cx - x0) + 2 * u * (x1 - cx);
        const ty = 2 * iu * (cy - y0) + 2 * u * (y1 - cy);
        const tz = 2 * iu * (cz - z0) + 2 * u * (z1 - cz);
        if (s > 0) cumDist += Math.hypot(px - prevX, py - prevY, pz - prevZ);
        prevX = px; prevY = py; prevZ = pz;
        const v0 = vBase + s * 2;
        posAttr.setXYZ(v0, px, py, pz);
        posAttr.setXYZ(v0 + 1, px, py, pz);
        tanAttr.setXYZ(v0, tx, ty, tz);
        tanAttr.setXYZ(v0 + 1, tx, ty, tz);
        distAttr.setX(v0, cumDist);
        distAttr.setX(v0 + 1, cumDist);
      }
    }
    posAttr.needsUpdate = true;
    tanAttr.needsUpdate = true;
    distAttr.needsUpdate = true;
  }

  private rotateBy(yaw: number, pitch: number): void {
    const step = new Quaternion().setFromAxisAngle(this.tmp.set(0, 1, 0), yaw);
    this.orient.multiply(step);
    step.setFromAxisAngle(this.tmp.set(1, 0, 0), pitch);
    this.orient.multiply(step).normalize();
  }

  private placeCamera(): void {
    const dist = this.fitDist * this.zoom;
    const target = this.tmp.set(this.center.x + this.pan.x, this.center.y + this.pan.y, this.pan.z);
    this.camera.quaternion.copy(this.orient);
    this.camera.position.set(0, 0, dist).applyQuaternion(this.orient).add(target);
    this.camera.up.set(0, 1, 0).applyQuaternion(this.orient);
    this.camera.updateMatrixWorld();
  }

  /** NormalBlending에서 가까운 점이 뒤에 가리지 않게 카메라 깊이 순으로 인덱스만 정렬한다. */
  private sortPointsByDepth(): void {
    const n = this.nodes.length;
    if (n <= 1 || !this.indexBuf) return;
    const e = this.camera.matrixWorldInverse.elements;
    const m2 = e[2]!, m6 = e[6]!, m10 = e[10]!, m14 = e[14]!;
    const depths = this.depthScratch;
    for (let i = 0; i < n; i += 1) {
      depths[i] = -(m2 * this.wx[i]! + m6 * this.wy[i]! + m10 * this.wz[i]! + m14);
    }
    // 먼 점부터 그리고 선택 표시만 맨 앞에 둔다. 실제 투영 좌표·고르기 순서는 그대로다.
    const selected = this.selection === null ? undefined : this.index.get(this.selection);
    if (selected !== undefined) depths[selected] = -Infinity;
    this.sortedIndices.sort((a, b) => depths[b]! - depths[a]!);
    this.indexBuf.needsUpdate = true;
  }

  // ── 점 크기·고르기 ─────────────────────────────────────────────────────────

  private screenOf(i: number): { x: number; y: number; depth: number } | null {
    if (!this.isVisible(this.ids[i]!)) return null;
    const v = this.tmp.set(this.wx[i]!, this.wy[i]!, this.wz[i]!).applyMatrix4(this.camera.matrixWorldInverse);
    const depth = -v.z;
    if (depth <= this.camera.near) return null;
    v.applyMatrix4(this.camera.projectionMatrix);
    return { x: (v.x + 1) / 2 * this.width, y: (1 - v.y) / 2 * this.height, depth };
  }

  private focusRange(): number {
    return Math.max(FOCUS_RANGE_MIN, this.fitDist * this.zoom * FOCUS_RANGE_RATIO);
  }

  private visibleRadiusPx(i: number, depth: number): number {
    const size = this.dataDirty ? this.baseSize(i) : this.size[i]!;
    const kind = this.nodes[i]!.kind;
    const sprite = Math.min(size * SPRITE_K * this.focalPx() / depth, spriteLimit(kind, this.maxSpriteCss));
    return (sprite * 0.5) * (kind === "core" ? CORE_NORM_R : BODY_NORM_R);
  }

  private baseSize(i: number): number {
    const node = this.nodes[i]!;
    const crowd = this.crowd;
    const crowdScale = node.kind === "core" ? 1 : lerp(1, 0.84, crowd);
    let s = this.radius[i]! * crowdScale * (node.kind === "topic" ? 0.84 : 1);
    if (node.id === this.hover || node.id === this.selection) s *= 1.32;
    return s;
  }

  // ── 그리기 ─────────────────────────────────────────────────────────────────

  private schedule(): void {
    if (this.raf || this.disposed || !this.renderer || (typeof document !== "undefined" && document.hidden)) return;
    this.raf = requestAnimationFrame((now) => this.frame(now));
  }

  private frame(now: number): void {
    this.raf = 0;
    const renderer = this.renderer;
    if (!renderer || this.disposed || !this.rgb) return;

    const tween = this.tween;
    if (tween) {
      const t = clamp((now - tween.t0) / tween.dur, 0, 1);
      const e = easeInOut(t);
      this.orient.slerpQuaternions(tween.orient0, tween.orient1, e);
      this.zoom = lerp(tween.zoom0, tween.zoom1, e);
      const focusIdx = tween.focusId !== undefined ? this.index.get(tween.focusId) : undefined;
      if (focusIdx !== undefined) {
        this.tmp.set(this.wx[focusIdx]! - this.center.x, this.wy[focusIdx]! - this.center.y, this.wz[focusIdx]!);
        this.pan.lerpVectors(tween.pan0, this.tmp, e);
      } else {
        this.pan.lerpVectors(tween.pan0, tween.pan1, e);
      }
      if (t >= 1) this.tween = null;
      this.viewDirty = true;
      this.depthDirty = true;
    }

    const changed = this.dataDirty || this.viewDirty;
    if (changed || (this.pulse && now - this.lastDraw >= PULSE_FRAME_MS)) {
      this.lastDraw = now;
      if (this.dataDirty) { this.writeBuffers(); this.dataDirty = false; }
      this.viewDirty = false;
      this.placeCamera();
      if (this.depthDirty) { this.sortPointsByDepth(); this.depthDirty = false; }
      this.writeUniforms(now);
      renderer.render(this.scene, this.camera);
      this.notifyView();
    }
    if (this.pulse || this.tween) this.schedule();
  }

  private notifyView(): void {
    const o = this.orient;
    const signature = [
      o.x, o.y, o.z, o.w, this.zoom, this.pan.x, this.pan.y, this.pan.z,
      this.width, this.height, this.fitDist, this.viewShiftX, this.viewShiftY,
    ]
      .map((v) => v.toFixed(4)).join(",");
    if (signature === this.lastView) return;
    this.lastView = signature;
    for (const listener of this.viewListeners) {
      try { listener(); } catch { /* DOM 동기 실패는 다음 그림으로 미룬다 */ }
    }
  }

  private writeUniforms(now: number): void {
    const rgb = this.rgb;
    if (!rgb) return;
    const tSec = (now - this.startTime) * 0.001;
    const lightFlag = this.light ? 1 : 0;
    const motionFlag = this.pulse ? 1 : 0;
    const focusDim = this.focus ? 1 : 0;

    if (this.backdropMat) {
      const u = this.backdropMat.uniforms;
      u.uLight!.value = lightFlag;
      u.uFocusDim!.value = focusDim;
      u.uTime!.value = tSec;
      u.uMotion!.value = motionFlag;
      (u.uCoreRgb!.value as Vector3).set(rgb.core[0] / 255, rgb.core[1] / 255, rgb.core[2] / 255);
      const bRgb = u.uBranchRgb!.value as Vector3[];
      const directions = u.uBranchDir!.value as Vector2[];
      const coreX = this.coreIndex >= 0 ? this.wx[this.coreIndex]! : this.center.x;
      const coreY = this.coreIndex >= 0 ? this.wy[this.coreIndex]! : this.center.y;
      SECTOR_BRANCHES.forEach((branch, idx) => {
        const hubId = branch === "description" ? "desc" : `mem:${branch}`;
        const hi = this.index.get(hubId);
        const c = branch === "description" ? rgb.description : rgb[branch];
        bRgb[idx]!.set(c[0] / 255, c[1] / 255, c[2] / 255);
        if (hi !== undefined && this.isVisible(hubId)) {
          directions[idx]!.set(this.wx[hi]! - coreX, this.wy[hi]! - coreY).normalize();
        } else {
          directions[idx]!.set(0, 0);
        }
      });
    }

    if (this.guideMat) {
      const c = this.light ? rgb.inkDim : rgb.inkDim;
      (this.guideMat.uniforms.uColor!.value as Vector3).set(c[0] / 255, c[1] / 255, c[2] / 255);
      this.guideMat.uniforms.uFocusDim!.value = focusDim;
    }

    if (this.dustMat) {
      this.dustMat.uniforms.uLight!.value = lightFlag;
      this.dustMat.uniforms.uFocus!.value = this.fitDist * this.zoom;
      this.dustMat.uniforms.uTime!.value = tSec;
      this.dustMat.uniforms.uMotion!.value = motionFlag;
    }

    if (this.ribbonMat) {
      const u = this.ribbonMat.uniforms;
      u.uFocus!.value = this.fitDist * this.zoom;
      u.uRange!.value = this.focusRange();
      u.uTime!.value = tSec;
      u.uMotion!.value = motionFlag;
      u.uLight!.value = lightFlag;
      (u.uFreshRgb!.value as Vector3).set(rgb.fresh[0] / 255, rgb.fresh[1] / 255, rgb.fresh[2] / 255);
    }

    if (this.pointMat) {
      const u = this.pointMat.uniforms;
      u.uFocus!.value = this.fitDist * this.zoom;
      u.uRange!.value = this.focusRange();
      u.uScale!.value = SPRITE_K * this.focalPx() * this.pixelRatio;
      u.uLight!.value = lightFlag;
      u.uTime!.value = tSec;
      u.uMotion!.value = motionFlag;
      (u.uFreshRgb!.value as Vector3).set(rgb.fresh[0] / 255, rgb.fresh[1] / 255, rgb.fresh[2] / 255);
      (u.uStaleRgb!.value as Vector3).set(rgb.stale[0] / 255, rgb.stale[1] / 255, rgb.stale[2] / 255);
      (u.uInkRgb!.value as Vector3).set(rgb.ink[0] / 255, rgb.ink[1] / 255, rgb.ink[2] / 255);
      (u.uStageRgb!.value as Vector3).set(rgb.stageCore[0] / 255, rgb.stageCore[1] / 255, rgb.stageCore[2] / 255);
    }
  }

  private nodeRgb(i: number): Rgb {
    return this.rgb![paletteKeyOf(this.nodes[i]!)];
  }

  private writeBuffers(): void {
    const rgb = this.rgb;
    if (!rgb) return;
    const crowd = this.crowd;
    const alphaScale = lerp(1, 0.88, crowd);
    const focus = this.focus;
    const linkRgb = rgb.link;
    const objectiveRgb = rgb.objective;

    const color = this.pointGeo.getAttribute("aColor") as BufferAttribute;
    const size = this.pointGeo.getAttribute("aSize") as BufferAttribute;
    const alpha = this.pointGeo.getAttribute("aAlpha") as BufferAttribute;
    const fresh = this.pointGeo.getAttribute("aFresh") as BufferAttribute;
    const stale = this.pointGeo.getAttribute("aStale") as BufferAttribute;
    const active = this.pointGeo.getAttribute("aActive") as BufferAttribute;
    const colors: Rgb[] = [];
    const shown: boolean[] = [];

    for (let i = 0; i < this.nodes.length; i += 1) {
      const node = this.nodes[i]!;
      const visible = this.isVisible(node.id);
      shown.push(visible);
      const c = this.nodeRgb(i);
      colors.push(c);
      color.setXYZ(i, c[0] / 255, c[1] / 255, c[2] / 255);
      this.size[i] = this.baseSize(i);
      size.setX(i, visible ? this.size[i]! : 0);
      const isDim = focus !== null && focus[i] !== 1;
      let a = node.kind === "core" || node.kind === "branch" || node.id === this.selection ? 0.99 : 0.96 * alphaScale;
      if (node.kind === "topic") a *= 0.78;
      if (node.kind === "objective" && focus === null) a *= 0.82;
      if (node.stale) a *= 0.62;
      // 다른 점에 호버 중이어도 선택 링이 둘린 점 자체는 어둠 속에 묻히지 않게 유지한다.
      if (isDim) a *= node.id === this.selection ? 0.55 : 0.14;
      alpha.setX(i, visible ? a : 0);
      fresh.setX(i, visible && node.fresh && !isDim ? 1 : 0);
      stale.setX(i, visible && node.stale && !isDim ? 1 : 0);
      const act = !visible ? 0 : node.id === this.selection ? 2 : node.id === this.hover ? 1 : 0;
      active.setX(i, act);
    }
    color.needsUpdate = true;
    size.needsUpdate = true;
    alpha.needsUpdate = true;
    fresh.needsUpdate = true;
    stale.needsUpdate = true;
    active.needsUpdate = true;

    const rWidth = this.ribbonGeo.getAttribute("aWidth") as BufferAttribute;
    const rAlpha = this.ribbonGeo.getAttribute("aAlpha") as BufferAttribute;
    const rPulse = this.ribbonGeo.getAttribute("aPulse") as BufferAttribute;
    const rColA = this.ribbonGeo.getAttribute("aColorA") as BufferAttribute;
    const rColB = this.ribbonGeo.getAttribute("aColorB") as BufferAttribute;
    const focusIndex = this.focusId !== null ? this.index.get(this.focusId) : undefined;
    const vertsPerEdge = (EDGE_SEGMENTS + 1) * 2;
    const lightMul = this.light ? 0.88 : 1.0;

    for (let e = 0; e < this.edgeList.length; e += 1) {
      const edge = this.edgeList[e]!;
      const live = shown[edge.a]! && shown[edge.b]!;
      const touches = focusIndex !== undefined && (edge.a === focusIndex || edge.b === focusIndex);
      let ea = live ? edge.baseAlpha * lightMul : 0;
      if (live && focusIndex !== undefined) {
        ea = touches ? clamp(edge.baseAlpha * 1.9 + 0.30, 0.78, 0.95) : edge.baseAlpha * 0.11;
      }
      const ew = !live ? 0 : touches ? Math.max(edge.baseWidth * 1.22, 2.2) : edge.baseWidth;
      const idlePulse = edge.isTrunk || (edge.kind === "link" && crowd === 0 && e % 2 === 0);
      const ep = !live ? 0 : touches ? 2 : idlePulse && focusIndex === undefined ? 1 : 0;

      let colA: Rgb = colors[edge.a]!;
      let colB: Rgb = colors[edge.b]!;
      if (edge.kind === "link") { colA = linkRgb; colB = linkRgb; }
      else if (edge.kind === "objective") {
        const c = touches ? linkRgb : objectiveRgb;
        colA = c; colB = c;
      } else if (!edge.isTrunk) {
        colA = colB;
      }

      const vBase = e * vertsPerEdge;
      for (let k = 0; k < vertsPerEdge; k += 1) {
        const v = vBase + k;
        rWidth.setX(v, ew);
        rAlpha.setX(v, ea);
        rPulse.setX(v, ep);
        rColA.setXYZ(v, colA[0] / 255, colA[1] / 255, colA[2] / 255);
        rColB.setXYZ(v, colB[0] / 255, colB[1] / 255, colB[2] / 255);
      }
    }
    rWidth.needsUpdate = true;
    rAlpha.needsUpdate = true;
    rPulse.needsUpdate = true;
    rColA.needsUpdate = true;
    rColB.needsUpdate = true;
  }
}

export function createMapRenderer(): MapWebglRenderer {
  return new MapWebglRendererImpl();
}
