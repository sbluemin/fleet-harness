import { ADMIRAL_STATE_AURA_GLSL } from "./admiral-glsl.js";
import {
  ADMIRAL_COAT_GLSL,
  ADMIRAL_POSE_GLSL,
  admiralStarGlsl,
  CAPE_DRAPE_GLSL,
  FACE_ARCS_GLSL,
  OP_UNION_GLSL,
  POSE_SPACE_GLSL,
  QUAKER_BODY_GLSL,
  QUAKER_COAT_GLSL,
  THOUGHT_BUBBLE_GLSL,
  TO_LINEAR_GLSL,
  type StarGestures,
} from "./body-glsl.js";
import { ACTOR_SANTA_HAT_GLSL, ADMIRAL_HATS_SDF_GLSL, QUAKER_DEFAULT_CAP_GLSL } from "./hat-glsl.js";
import { MONGLE_BODY_GLSL, MONGLE_SDF_MATH_GLSL } from "./mongle-glsl.js";
import { ADMIRAL_CAPE_VALUES, ADMIRAL_FACE_VALUES, COMMODORE_MARK, QUAKER_BLUSH_SIZE } from "./surface-values.js";

/** 걸어 다니는 3D 몸(더 월드·바탕화면)의 셰이더. 몸은 `ACTOR_KIND`(0=몽글이, 1=퀘이커, 2=제독)마다 따로 컴파일한다. */

const CAPE = ADMIRAL_CAPE_VALUES.actor;
const FACE = ADMIRAL_FACE_VALUES.actor;

/** three.js가 정한 톤매핑과 출력 색 공간으로 마무리한다. */
const ACTOR_OUTPUT_GLSL = /* glsl */ `
#if defined( TONE_MAPPING )
  fragColor.rgb = toneMapping( fragColor.rgb );
#endif
  fragColor = linearToOutputTexel( fragColor );
`;

export const ACTOR_VERTEX = /* glsl */ `
uniform vec3 uCharCenter;
uniform float uCharScale;
uniform float uBoundRad;
out vec3 vWorldPos;

void main() {
  vec3 wp = uCharCenter + position * (uBoundRad * uCharScale);
  vWorldPos = wp;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

/** 걸어 다니는 제독만 하는 손뼉(23)과 낚시(25~27) 자세. */
const ACTOR_STAR_GESTURES: StarGestures = {
  leftArm: /* glsl */ `  if (uWorldAnim == 23) {
    float phC = (uAnimPhase > 0.001) ? uAnimPhase : (uTime + uPhase);
    float cIn = pow(max(0.0, sin(phC * 12.6)), 2.0);
    armLTip = mix(armLTip, vec3(-0.24, 0.04, 0.34), cIn * 0.65);
  } else if (uWorldAnim == 25) {
    float phF = clamp(uAnimPhase, 0.0, 1.0);
    float castBal = smoothstep(0.0, 0.38, phF) * (1.0 - smoothstep(0.68, 1.0, phF));
    armLTip = mix(armLTip, vec3(-0.54, 0.08, -0.10), castBal * 0.75);
  } else if (uWorldAnim == 26) {
    armLTip = mix(armLTip, vec3(-0.50, 0.05, 0.08), 0.72);
  } else if (uWorldAnim == 27) {
    float tugA = 0.5 + 0.5 * sin((uTime + uPhase) * 17.5);
    armLTip = mix(armLTip, vec3(-0.26, 0.08 + tugA * 0.05, 0.24 - tugA * 0.10), 0.92);
  }
`,
  rightArm: /* glsl */ `  if (uWorldAnim == 23) {
    float phC = (uAnimPhase > 0.001) ? uAnimPhase : (uTime + uPhase);
    float cIn = pow(max(0.0, sin(phC * 12.6)), 2.0);
    armRTip = mix(armRTip, vec3(0.24, 0.04, 0.34), cIn * 0.65);
  } else if (uWorldAnim == 25) {
    // fish-cast: 오른 별 팔을 뒤로 힘차게 치켜들었다가 앞으로 휘두르며 캐스팅
    float phF = clamp(uAnimPhase, 0.0, 1.0);
    vec3 backTip = vec3(0.42, 0.54, -0.22);
    vec3 whipTip = vec3(0.34, 0.16, 0.46);
    vec3 holdTip = vec3(0.36, 0.10, 0.36);
    vec3 castTip = (phF < 0.38)
      ? mix(armRTip, backTip, smoothstep(0.0, 0.38, phF))
      : (phF < 0.68
        ? mix(backTip, whipTip, smoothstep(0.38, 0.68, phF))
        : mix(whipTip, holdTip, smoothstep(0.68, 1.0, phF)));
    armRTip = mix(armRTip, castTip, 0.94);
  } else if (uWorldAnim == 26) {
    // fish-wait: 오른 별 팔을 앞으로 부드럽게 뻗어 낚싯대 받침
    float bobR = sin((uTime + uPhase) * 1.8) * 0.025;
    armRTip = mix(armRTip, vec3(0.36, 0.10 + bobR, 0.36), 0.90);
  } else if (uWorldAnim == 27) {
    // fish-bite: 입질 순간 양팔을 몸쪽으로 힘껏 당기는 릴링 자세
    float tugA = 0.5 + 0.5 * sin((uTime + uPhase) * 17.5);
    armRTip = mix(armRTip, vec3(0.28, 0.14 + tugA * 0.06, 0.22 - tugA * 0.12), 0.92);
  }
`,
  legs: /* glsl */ `  if (uWorldAnim == 27) {
    legLTip += vec3(-0.08, 0.03, 0.12);
    legRTip += vec3( 0.08, 0.03, 0.12);
  }
`,
};

/**
 * 액터 종류(`ACTOR_KIND`: 0=일반 몽글, 1=진급 퀘이커, 2=별빛 요정)별로 전처리기 분기하는 프래그먼트 셰이더.
 *
 * Windows ANGLE(Direct3D11/FXC)에서 헬퍼 인라인·루프 전개로 인한 링크 시간 폭발과 GPU 프로세스 행을 막기 위해
 * 균일(uniform) 기반 `AnimRig` 계산은 CPU로 옮기고, `mapScene` 호출은 단일 비전개 루프로 통합하며,
 * 미사용 외형·소품·털 분기는 `ACTOR_KIND` 전처리기로 컴파일 전에 제거한다.
 */
export const ACTOR_FRAGMENT = /* glsl */ `
#ifndef ACTOR_KIND
#define ACTOR_KIND 0
#endif

in vec3 vWorldPos;
out vec4 fragColor;

uniform mat4 uViewProj;
uniform vec3 uCharCenter;
uniform float uCharScale;
uniform float uBoundRad;
uniform float uCharYaw;
uniform float uTime;
uniform float uPhase;
uniform float uFuzz;
uniform int uBaseId;
uniform int uShape;
uniform int uQuaker;
uniform int uState;
uniform int uActivity;
uniform int uPrevState;
uniform int uPrevActivity;
uniform int uRole;
uniform int uHat;
uniform int uGiftHat;
uniform int uCape;
#if ACTOR_KIND == 2
uniform int uAdmiralState; // -1은 기존 월드 플레이어
uniform int uTrail;
#else
uniform float uCapeOffset;
#endif
uniform int uWorldAnim;
uniform int uPrevWorldAnim;
uniform float uAnimPhase;
uniform float uMoveSpeed;
uniform float uJumpVel;
uniform float uBlush;
uniform float uRainUmbrella;
uniform vec2 uHeadClearance;
uniform float uSnowWeather;
uniform float uNightGlow;
uniform float uSceneNight;
uniform float uHover;
uniform vec3 uBaseCol;
uniform vec3 uWorldLightDir;
uniform vec3 uWorldTint;
uniform vec3 uWarmLightDir;
uniform float uWarmLightStrength;
uniform int uLoopZero; // 항상 0 — FXC가 루프를 강제 전개(unroll)하지 못하게 막는 가드
uniform int uPropPasses;
uniform float uPropScaleIn;
uniform float uPropScaleOut;
uniform vec4 uRig0; // offset.xyz, roll
uniform vec4 uRig1; // scale.xyz, yawAdd
uniform vec4 uRig2; // pitchAdd, eyeShift.xy, eyeBlink
uniform vec2 uWingFwd;
uniform vec4 uRig3; // wingFlapL, wingFlapR, hatBounce, supermanPose
uniform vec4 uRig4; // fightPose, legStride, auraBoost, blushAdd
uniform int uRigExprMode;

${MONGLE_SDF_MATH_GLSL}

#if ACTOR_KIND == 0
${MONGLE_BODY_GLSL}

#else
${OP_UNION_GLSL}
#endif

#if ACTOR_KIND == 1
${QUAKER_BODY_GLSL}
#endif

${ADMIRAL_POSE_GLSL}

${FACE_ARCS_GLSL}

${POSE_SPACE_GLSL}

#if ACTOR_KIND == 2
${admiralStarGlsl(ACTOR_STAR_GESTURES)}
#endif

// 비행 중에도 자수가 천의 실제 폭과 밑단을 따르도록 거리장과 재질에 같은 재단선을 쓴다.
${CAPE_DRAPE_GLSL}

CapeDrape capeDrape(float y, float sm) {
  float lenSpan = mix(0.48, 0.62, sm);
  float u = clamp((-0.09 - y) / lenSpan, 0.0, 1.0);
  float flightWind = (uWorldAnim == 21) ? 6.2
    : ((uWorldAnim == 17) ? 5.6
    : ((uWorldAnim == 16) ? mix(3.8, 6.4, sm)
    : ((uWorldAnim == 24) ? 3.2
    : ((uWorldAnim == 2) ? 2.6 : 0.0))));
  float spd = clamp(uMoveSpeed + flightWind, 0.0, 11.5);
  float billow = (0.11 + spd * ${CAPE.billowPerSpeed} + max(0.0, -uJumpVel) * 0.048) * (u * u);
  float hemY = mix(-0.56, -0.68, sm) + billow * mix(0.22, 0.08, sm);
  float halfW = mix(0.23, mix(0.38, 0.42, sm), u);
  return CapeDrape(u, spd, billow, hemY, halfW);
}

float sdStarlightCape(vec3 q, float t, AnimRig rig) {
  // 몽글 노란 별의 앞면은 깨끗하게 비우고 등 뒤에서만 펄럭이는 미니 별빛 망토 (슈퍼맨 비행 시 전방 기울임에서도 등판 관통 방지)
  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  CapeDrape cape = capeDrape(q.y, sm);
  float u = cape.u;
  float spd = cape.speed;
  float spiralWave = (uWorldAnim == 21) ? (sin(t * 14.0 - u * 7.5 + q.x * 5.0) * 0.045 * u) : 0.0;
  float flutter = sin(t * (${CAPE.rate} + spd * ${CAPE.ratePerSpeed}) - u * ${CAPE.wave} + q.x * 4.0) * (${CAPE.sway} + spd * ${CAPE.swayPerSpeed}) * (u * u) + spiralWave;
  float midY = 0.5 * (-0.09 + cape.hemY);
  // 모서리 반경을 키운 만큼 재단선에서 0.01씩 덜어 외곽 폭과 기장은 유지한다.
  float halfH = max(0.07, 0.5 * (-0.11 - cape.hemY));
  float curveZ = mix(-0.425, -0.465, sm) - mix(0.12, 0.18, sm) * u - cape.billow * mix(1.0, 0.72, sm) + flutter + mix(0.20, 0.10, sm) * q.x * q.x;
  vec3 cp = vec3(q.x, q.y - midY, q.z - curveZ);
  return sdRoundBox(cp, vec3(cape.halfW, halfH, 0.005), 0.032) * 0.65;
}

// 직물에 고정한 짧은 결은 가까울 때만 남겨 원경에서 점무늬가 튀지 않게 한다.
float clothNap(vec3 weave, float camDist) {
  if (camDist >= 20.0) return 0.0;
  return (noise3(weave) - 0.5) * (1.0 - smoothstep(11.0, 20.0, camDist));
}

${ADMIRAL_HATS_SDF_GLSL}

#if ACTOR_KIND != 2
${ACTOR_SANTA_HAT_GLSL}
#endif

#if ACTOR_KIND == 1
${QUAKER_DEFAULT_CAP_GLSL.actor}

// 진급 퀘이커 3종 상시 개별 휘장(목·가슴 영역에 배치해 들꽃 화관 등 모든 선물 모자·우산과 무충돌).
vec2 mapQuakerInsignia(vec2 res, vec3 pq, float sMin, float t) {
  if (uQuaker == 1) {
    // 토리: 좌측 상단 가슴 에메랄드 쌍잎 브로치(솜털 밖으로 또렷하게 안착)
    vec3 ip = pq - vec3(-0.145, -0.445, 0.358);
    ip.xz = rot2(-0.28) * ip.xz;
    vec3 lfA = ip - vec3(-0.040, 0.028, 0.012); lfA.xy = rot2(0.54) * lfA.xy;
    vec3 lfB = ip - vec3( 0.042, 0.014, 0.014); lfB.xy = rot2(-0.60) * lfB.xy;
    float leaves = min(
      sdEllipsoid(lfA, vec3(0.082, 0.038, 0.028)),
      sdEllipsoid(lfB, vec3(0.070, 0.034, 0.026))
    );
    float pin = sdSphere(ip - vec3(0.0, -0.010, 0.030), 0.023);
    res = opU(res, vec2(leaves * sMin, 16.0));
    res = opU(res, vec2(pin * sMin, 4.0));
  } else if (uQuaker == 2) {
    // 보리: 크림 가슴 위 진홍 로제트 바탕 + 정교한 금빛 앵커 브로치(솜털 밖으로 선명하게 돌출)
    vec3 bp = pq - vec3(0.0, -0.445, 0.382);
    float medallion = sdEllipsoid(bp, vec3(0.106, 0.106, 0.036));
    vec3 ribbon = vec3(abs(bp.x), bp.yz) - vec3(0.044, -0.105, -0.006);
    ribbon.xy = rot2(0.24) * ribbon.xy;
    float tails = sdRoundBox(ribbon, vec3(0.012, 0.043, 0.003), 0.017);
    res = opU(res, vec2(min(medallion, tails) * sMin, 16.0));

    vec3 ap = bp - vec3(0.0, 0.004, 0.038);
    float shaft = sdCapsule(ap, vec3(0.0, -0.056, 0.0), vec3(0.0, 0.048, 0.0), 0.013);
    float crossB = sdCapsule(ap, vec3(-0.042, 0.022, 0.0), vec3(0.042, 0.022, 0.0), 0.011);
    float ringTop = sdSphere(ap - vec3(0.0, 0.058, 0.0), 0.017);
    float fx = clamp(ap.x, -0.050, 0.050);
    float fy = -0.056 + (fx * fx) * 14.0;
    float fluke = length(ap - vec3(fx, fy, 0.0)) - 0.012;
    float anchor = min(min(shaft, crossB), min(ringTop, fluke));
    res = opU(res, vec2(anchor * sMin, 4.0));
  } else {
    // 도리: 목선 전체를 부드럽게 감싸는 하늘빛 스카프 + 우측 매듭 + 등 뒤로 흩날리는 스카프 자락(앞·옆·뒤 모두 식별)
    vec3 sp = pq - vec3(0.0, -0.370, 0.0);
    float rEll = length(sp.xz / vec2(0.462, 0.442));
    float ringWave = 0.020 * sp.x * sp.z / max(dot(sp.xz, sp.xz), 1e-6);
    vec2 qRing = vec2((rEll - 1.0) * 0.44, sp.y + ringWave);
    float collar = (length(qRing) - 0.064) * 0.85;
    float knot = sdEllipsoid(pq - vec3(0.31, -0.400, 0.29), vec3(0.078, 0.064, 0.068));

    float sway = sin(t * 2.5) * 0.026;
    // 등 뒤 오른쪽 어깨를 따라 부드럽게 흘러내리는 2갈래 스카프 꼬리
    vec3 t1 = pq - vec3(0.24 + sway * 0.4, -0.53, -0.38 - sway * 0.3);
    t1.xy = rot2(-0.18 + sway * 1.4) * t1.xy;
    t1.yz = rot2(0.32) * t1.yz;
    float tail1 = sdRoundBox(t1, vec3(0.063, 0.146, 0.009), 0.029) * 0.80;

    vec3 t2 = pq - vec3(0.13 - sway * 0.3, -0.56, -0.42 + sway * 0.2);
    t2.xy = rot2(0.12 - sway * 1.1) * t2.xy;
    t2.yz = rot2(0.38) * t2.yz;
    float tail2 = sdRoundBox(t2, vec3(0.052, 0.120, 0.008), 0.026) * 0.80;

    // 앞면 짧은 매듭 꼬리
    vec3 tf = pq - vec3(0.28, -0.49, 0.34);
    tf.xy = rot2(-0.25) * tf.xy;
    tf.yz = rot2(-0.18) * tf.yz;
    float tailF = sdRoundBox(tf, vec3(0.048, 0.086, 0.016), 0.016) * 0.85;

    float scarf = smin(collar, knot, 0.038);
    scarf = min(scarf, min(tailF, min(tail1, tail2)));
    res = opU(res, vec2(scarf * sMin, 16.0));
  }
  return res;
}
#endif

#if ACTOR_KIND == 1
float sdQuakerWings(vec3 pq, AnimRig rig) {
  vec3 wl = pq - vec3(-0.44, -0.43, -0.03);
  wl.xz = rot2(-uWingFwd.x) * wl.xz;
  wl.xy = rot2(0.28 + rig.wingFlapL) * wl.xy;
  float dwL = sdEllipsoid(wl - vec3(-0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13));
  vec3 wr = pq - vec3(0.44, -0.43, -0.03);
  wr.xz = rot2(uWingFwd.y) * wr.xz;
  wr.xy = rot2(-0.28 - rig.wingFlapR) * wr.xy;
  float dwR = sdEllipsoid(wr - vec3(0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13));
  return min(dwL, dwR);
}
#endif

float sdPlushOnly(vec3 q, AnimRig rig) {
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
#if ACTOR_KIND == 2
  return sdMarioStar(q, rig) * sMin;
#elif ACTOR_KIND == 1
  float d = sdQuakerBody(q) * sMin;
  vec3 pq = q - vec3(0.0, 0.08, 0.0);
  return min(d, sdQuakerWings(pq, rig) * sMin);
#else
  return sdMongleBody(q, uShape) * sMin;
#endif
}

#if ACTOR_KIND != 2
${THOUGHT_BUBBLE_GLSL}

vec2 mapWorldActivityProps(vec2 res, vec3 q, float sMin, float t, int worldAnim, int state, int activity, float propScale) {
  if (propScale <= 0.02) return res;
  float ps = clamp(propScale, 0.02, 1.2);

#if ACTOR_KIND == 0
  // 월드 전용 이모트(wave/cheer/spin/clap/twirl) 및 윙맨 비행 시 일반 몽글이도 귀여운 솜손 제스처 표현
  if (worldAnim == 8) {
    vec3 wp = (q - vec3(0.64, 0.26, 0.24)) / ps;
    wp.xy = rot2(sin(uAnimPhase * 11.5) * 0.42) * wp.xy;
    res = opU(res, vec2(sdSphere(wp - vec3(0.06, 0.10, 0.0), 0.13) * ps * sMin, 7.0));
  } else if (worldAnim == 9 || worldAnim == 10) {
    float lift = abs(sin(uAnimPhase * 7.2)) * 0.16;
    float paws = sdSphere(vec3(abs(q.x), q.yz) - vec3(0.68, 0.18 + lift, 0.22), 0.125 * ps);
    res = opU(res, vec2(paws * sMin, 7.0));
  } else if (worldAnim == 16 || worldAnim == 17) {
    // 윙맨 동행 비행·유성 급강하 시 양 솜손을 쭉 뻗어 하늘을 나는 귀여운 실루엣
    float smF = (worldAnim == 17) ? 0.65 : smoothstep(0.8, 5.5, uMoveSpeed);
    float flut = sin(t * mix(7.0, 14.0, smF)) * 0.06;
    vec3 pL = mix(vec3(-0.66, 0.04 + flut, 0.24), vec3(-0.56, 0.26 + flut * 0.5, 0.34), smF);
    vec3 pR = mix(vec3( 0.66, 0.04 - flut, 0.24), vec3( 0.56, 0.26 - flut * 0.5, 0.34), smF);
    float paws = min(sdSphere(q - pL, 0.125 * ps), sdSphere(q - pR, 0.125 * ps));
    res = opU(res, vec2(paws * sMin, 7.0));
  } else if (worldAnim == 20 || worldAnim == 21 || worldAnim == 22) {
    // 이륙 화이팅·상승·히어로 착지 시 양 솜손 번쩍
    float phH = clamp(uAnimPhase, 0.0, 1.0);
    float raise = (worldAnim == 21) ? 0.28 : ((phH > 0.36) ? 0.24 : -0.06);
    float paws = sdSphere(vec3(abs(q.x), q.yz) - vec3(0.64, 0.16 + raise, 0.26), 0.125 * ps);
    res = opU(res, vec2(paws * sMin, 7.0));
  } else if (worldAnim == 23) {
    // clap: 가슴 앞에서 양 솜손을 리드미컬하게 짝짝!
    float phC = (uAnimPhase > 0.001) ? uAnimPhase : t;
    float clapHit = pow(max(0.0, sin(phC * 12.6)), 2.0);
    float hop = abs(sin(phC * 6.3));
    float cx = mix(0.38, 0.13, clapHit);
    float cy = -0.06 + hop * 0.06;
    float paws = sdSphere(vec3(abs(q.x), q.yz) - vec3(cx, cy, 0.50), 0.118 * ps);
    res = opU(res, vec2(paws * sMin, 7.0));
  } else if (worldAnim == 24) {
    // twirl: 양 솜손을 활짝 펼쳐 우아하게 360° 피루엣!
    float u = (uAnimPhase > 0.001) ? fract(uAnimPhase / 1.15) : fract(t * 0.85);
    float arc = sin(u * 3.1415926);
    float paws = sdSphere(vec3(abs(q.x), q.yz) - vec3(0.72, 0.14 + arc * 0.12, 0.16), 0.125 * ps);
    res = opU(res, vec2(paws * sMin, 7.0));
  } else
#endif
  if (state == 1) {
    const bool bird = ACTOR_KIND == 1;
    if (activity == 1) {
      // 생각 중 말풍선 1→2→3 점진적 생성 루프 (약 2.4초 주기)
      float cyc = fract(t * 0.42);
      float s1 = thoughtBubbleScale(cyc, 0.02, 0.15, 0.80, 0.92, 0.22) * ps;
      float s2 = thoughtBubbleScale(cyc, 0.20, 0.34, 0.83, 0.95, 0.24) * ps;
      float s3 = thoughtBubbleScale(cyc, 0.38, 0.54, 0.86, 0.98, 0.28) * ps;
      float pulse = sin(t * 3.8) * 0.022;
      float cloudBounce = sin(clamp((cyc - 0.38) / 0.16, 0.0, 1.0) * 3.1415926) * 0.032;
      // 퀘이커는 모자 챙을 피해 볼 바깥쪽으로, 책과 필기도구는 부리 아래로 내린다.
      if (bird) q -= vec3(0.08, -0.09, 0.02);
      float dB = 1e5;
      if (s1 > 0.02) dB = min(dB, sdSphere(q - vec3(0.46, 0.42 + pulse, 0.24), 0.048 * s1));
      if (s2 > 0.02) dB = min(dB, sdSphere(q - vec3(0.58, 0.56 + pulse * 1.4, 0.22), 0.072 * s2));
      if (s3 > 0.02) dB = min(dB, sdSphere(q - vec3(0.74, 0.72 + pulse * 1.8 + cloudBounce, 0.20), 0.105 * s3));
      if (dB < 1e4) res = opU(res, vec2(dB * sMin, 3.0));
      if (!bird) res = opU(res, vec2(sdSphere(q - vec3(-0.22, -0.34 + abs(sin(t * 4.5)) * 0.04, 0.48), 0.11 * ps) * sMin, 7.0));
    } else if (activity == 2) {
      if (bird) q.y += 0.10;
      vec3 bp = (q - vec3(0.0, -0.38, 0.56)) / ps; bp.yz = rot2(0.32) * bp.yz;
      // 두 장을 책등에서 맞물리게 하고 가장자리만 둥글게 말아 준다.
      vec3 page = vec3(abs(bp.x), bp.yz) - vec3(0.18, 0.0, 0.02);
      page.xz = rot2(0.28) * page.xz;
      page.z += 0.28 * page.x * page.x;
      res = opU(res, vec2(sdRoundBox(page, vec3(0.170, 0.128, 0.013), 0.022) * ps * sMin, 19.0));
      if (!bird) res = opU(res, vec2(min(sdSphere(q - vec3(-0.35, -0.42, 0.56), 0.10 * ps), sdSphere(q - vec3(0.35, -0.42 + max(0.0, sin(t * 2.8)) * 0.08, 0.56), 0.10 * ps)) * sMin, 7.0));
    } else if (activity == 3) {
      if (bird) q.y += 0.10;
      vec3 np = (q - vec3(-0.30, -0.42, 0.54)) / ps; np.yz = rot2(0.22) * np.yz;
      res = opU(res, vec2(sdRoundBox(np, vec3(0.181, 0.126, 0.013), 0.025) * ps * sMin, 19.0));
      vec3 sc = vec3(sin(t * 14.0) * 0.05, cos(t * 11.0) * 0.035, 0.0);
      vec3 pp = (q - (vec3(0.18, -0.30, 0.58) + sc)) / ps; pp.xy = rot2(-0.72) * pp.xy;
      // 기존 길이 안에서 연필 끝만 둥글게 좁힌다.
      float pencilR = clamp(0.046 + (pp.x + 0.19) * 0.40, 0.018, 0.046);
      pp.x -= clamp(pp.x, -0.258, 0.23);
      res = opU(res, vec2((length(pp) - pencilR) * ps * sMin, 6.0));
      if (!bird) res = opU(res, vec2(sdSphere(q - (vec3(0.26, -0.25, 0.56) + sc * 0.8), 0.10 * ps) * sMin, 7.0));
    } else if (activity == 4 && !bird) {
      float lift = sin(t * 5.2) * 0.12;
      float paws = sdSphere(vec3(abs(q.x), q.yz) - vec3(0.74, 0.08 + lift, 0.18), 0.12 * ps);
      res = opU(res, vec2(paws * sMin, 7.0));
    } else if (activity == 5) {
      if (bird) q.y += 0.06;
      vec3 tp = (q - vec3(0.46, 0.04, 0.44)) / ps; tp.xy = rot2(0.32 + sin(t * 2.6) * 0.25) * tp.xy;
      // 망원경 길이는 그대로 두고 몸통 안에 완전히 가려지던 렌즈를 남색 테두리 밖으로 드러낸다.
      res = opU(res, vec2(sdRoundCone(tp, vec3(-0.18, 0.0, 0.0), vec3(0.232, 0.0, 0.0), 0.055, 0.095) * ps * sMin, 5.0));
      res = opU(res, vec2(sdEllipsoid(tp - vec3(0.307, 0.0, 0.0), vec3(0.068, 0.080, 0.080)) * ps * sMin, 20.0));
      if (!bird) res = opU(res, vec2(sdSphere(q - vec3(0.44, -0.10, 0.45), 0.105 * ps) * sMin, 7.0));
    } else if (activity == 6 && bird) {
      vec3 wand = (q - vec3(0.58, -0.14, 0.26)) / ps;
      wand.xy = rot2(-0.55 + sin(t * 6.5) * 0.30) * wand.xy;
      float rod = sdCapsule(wand, vec3(0.0), vec3(0.0, 0.34, 0.0), 0.028);
      res = opU(res, vec2(rod * ps * sMin, 4.0));
      res = opU(res, vec2(sdSphere(wand - vec3(0.0, 0.36, 0.0), 0.062) * ps * sMin, 3.0));
    } else if (activity == 7 && bird) {
      vec3 sp = (q - vec3(0.74, 0.50 + sin(t * 4.2) * 0.03, 0.24)) / ps;
      float bubble = sdRoundBox(sp, vec3(0.15, 0.085, 0.038), 0.075);
      float tail = sdSphere(sp - vec3(-0.12, -0.12, 0.0), 0.050);
      res = opU(res, vec2(smin(bubble, tail, 0.045) * ps * sMin, 3.0));
    } else if (activity == 6) {
      vec3 wp = (q - vec3(0.66, 0.26, 0.22)) / ps; wp.xy = rot2(sin(t * 6.5) * 0.35) * wp.xy;
      res = opU(res, vec2(sdSphere(wp - vec3(0.05, 0.08, 0.0), 0.125) * ps * sMin, 7.0));
    }
  }
  return res;
}

vec2 applyActivityProps(vec2 res, vec3 q, float sMin, float t) {
  for (int k = min(uLoopZero, 0); k < 2; k++) {
    if (k >= uPropPasses) break;
    int wa = (k == 0) ? uWorldAnim : uPrevWorldAnim;
    int st = (k == 0) ? uState : uPrevState;
    int ac = (k == 0) ? uActivity : uPrevActivity;
    float sc = (k == 0) ? uPropScaleIn : uPropScaleOut;
    res = mapWorldActivityProps(res, q, sMin, t, wa, st, ac, sc);
  }
  return res;
}
#endif

// sin(6θ) = 3sin(2θ) - 4sin³(2θ). 중심에서 각도를 구하지 않고 잎맥 여섯 갈래를 접는다.
float leafWave(vec2 p) {
  float s = 2.0 * p.x * p.y / max(dot(p, p), 1e-6);
  return s * (3.0 - 4.0 * s * s);
}

vec2 mapRainLeafUmbrella(vec2 res, vec3 q, float topY, float stemClearX, float hb, float sMin, float t) {
  if (uRainUmbrella <= 0.02 || uWorldAnim == 16 || uWorldAnim == 17 || uWorldAnim == 21) return res;
  float pop = smoothstep(0.0, 1.0, clamp(uRainUmbrella, 0.0, 1.0));
  float sway = sin(t * 2.5 + 0.6) * 0.055;
  float extension = max(0.0, uHeadClearance.x - topY);
  topY += extension;
  stemClearX = max(stemClearX, uHeadClearance.y);
  bool hasHatClearance = stemClearX > 0.01;
  float liftY = hasHatClearance ? 0.14 : 0.12;
  vec3 up = q - vec3(0.0, topY + liftY + hb * 0.42, -0.03);
  up.xy = rot2(0.09 + sway) * up.xy;
  up.yz = rot2(-0.14) * up.yz;
  vec3 ls = up / max(pop, 0.04);

  // 지브리 토토로풍 초록 연잎 돔 캐노피 (mId == 12): 완만한 아치 곡면 + 6갈래 잎맥 물결
  float radX = hasHatClearance ? max(0.54, min(0.62, stemClearX * 0.92)) : 0.54;
  float radZ = hasHatClearance ? max(0.52, min(0.58, stemClearX * 0.86)) : 0.52;
  vec2 radial = ls.xz / vec2(radX / 0.54, radZ / 0.52);
  float r2 = dot(radial, radial);
  float archY = ls.y - 0.34 + 0.24 * r2 + 0.016 * leafWave(ls.xz) * smoothstep(0.08, 0.45, length(ls.xz));
  float canopy = sdEllipsoid(vec3(ls.x, archY, ls.z), vec3(radX, 0.064, radZ)) * 0.76;
  float tipBud = sdSphere(ls - vec3(0.0, 0.415, 0.0), 0.042);
  res = opU(res, vec2(min(canopy, tipBud) * pop * sMin, 12.0));

  // 가늘고 자연스러운 잎사귀 줄기 (mId == 13):
  // 모자·안테나 착용 시에는 모자 상단 위로 먼저 꺾어 바깥쪽(stemClearX)으로 우회해 내려가므로 모자 챙·크라운을 관통하지 않는다.
  float stem;
  if (hasHatClearance) {
    vec3 elbow = vec3(stemClearX, 0.14, -0.02);
    vec3 grip = vec3(stemClearX + 0.04, -0.44 - extension, 0.04);
    float stemUpper = sdCapsule(ls, vec3(0.0, 0.33, 0.0), elbow, 0.023);
    float stemLower = sdCapsule(ls, elbow, grip, 0.023);
    stem = smin(stemUpper, stemLower, 0.055);
  } else {
    stem = sdCapsule(ls, vec3(0.0, 0.33, 0.0), vec3(0.24, -0.22, -0.04), 0.024);
  }
  res = opU(res, vec2(stem * pop * sMin, 13.0));
  return res;
}

#if ACTOR_KIND == 2
vec3 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float t = uTime + uPhase;

  // mId == 11: 몽글몽글 소프트 새틴 쿠션 마리오 스타
  float starD = sdMarioStar(q, rig) * sMin;
  vec2 res = vec2(starD, 11.0);

  // 등 뒤에서만 펄럭이는 3종 미니 망토 (uCape == 3이면 망토 없음)
  if (uCape != 3) {
    res = opU(res, vec2(sdStarlightCape(q, t, rig) * sMin, 9.0));
  }

  // 4종 모자 100% 호환 + 모자 없음 전용: 별 꼭짓점 주변을 은은히 맴도는 작은 별빛 반짝임 2기
  float hb = rig.hatBounce;
  if (uHat == 3) {
    vec3 sp = q - vec3(0.0, 0.68 + hb * 0.5, 0.0);
    vec3 m1 = vec3(cos(t * 2.2) * 0.29, sin(t * 3.1) * 0.052 + 0.03, sin(t * 2.2) * 0.29);
    vec3 m2 = vec3(cos(t * 2.2 + 3.14159) * 0.25, -sin(t * 2.7) * 0.042 - 0.02, sin(t * 2.2 + 3.14159) * 0.25);
    float motes = min(sdSphere(sp - m1, 0.033), sdSphere(sp - m2, 0.024));
    res = opU(res, vec2(motes * sMin, 10.0));
  } else if (uHat != 6) {
    float hatY = (uHat == 4) ? 0.46 : ((uHat == 1) ? 0.52 : 0.49);
    res = mapAdmiralHats(res, q - vec3(0.0, hatY, 0.0), hb, sMin, uHat);
  }
  if (uRainUmbrella > 0.02) {
    float umbTop = (uHat == 3) ? 0.58 : ((uHat == 4) ? 0.62 : ((uHat == 2) ? 0.74 : 0.72));
    float stemClearX = (uHat == 3) ? 0.0 : ((uHat == 2) ? 0.74 : ((uHat == 0) ? 0.62 : 0.48));
    res = mapRainLeafUmbrella(res, q, umbTop, stemClearX, hb, sMin, t);
  }
  return vec3(res, starD);
}
#else
vec2 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float t = uTime + uPhase;

#if ACTOR_KIND == 1
  vec2 res = vec2(sdQuakerBody(q) * sMin, 0.0);
  vec3 pq = q - vec3(0.0, 0.08, 0.0);
  res = opU(res, vec2(sdQuakerWings(pq, rig) * sMin, 7.0));

  vec3 el = pq - vec3(-0.38, -0.39, 0.06); el.xy = rot2(0.32) * el.xy;
  vec3 er = pq - vec3( 0.38, -0.39, 0.06); er.xy = rot2(-0.32) * er.xy;
  res = opU(res, vec2(min(sdRoundBox(el, vec3(0.105,0.036,0.072), 0.024), sdRoundBox(er, vec3(0.105,0.036,0.072), 0.024)) * sMin, 4.0));

  vec3 bp = pq - vec3(0.0, -0.16, 0.47);
  res = opU(res, vec2(sdRoundCone(bp, vec3(0.0, 0.048, -0.02), vec3(0.0, -0.082, 0.105), 0.090, 0.030) * sMin, 6.0));

  res = applyActivityProps(res, q, sMin, t);
  res = mapQuakerInsignia(res, pq, sMin, t);
  bool santaActive = (uRole == 0 && uHat == 5 && uSnowWeather > 0.02);
  if (santaActive) {
    float santaPop = smoothstep(0.02, 0.45, clamp(uSnowWeather, 0.0, 1.0));
    res = mapSantaHat(res, pq - vec3(0.0, 0.39, 0.0), rig.hatBounce, sMin, t, santaPop);
  } else if (uHat == 5) {
    res = mapCommanderGarrisonCap(res, pq - vec3(0.0, 0.41, 0.0), rig.hatBounce, sMin);
  } else if (uHat != 6) {
    res = mapAdmiralHats(res, pq - vec3(0.0, 0.41, 0.0), rig.hatBounce, sMin, uHat);
  }
  if (uRainUmbrella > 0.02) {
    float umbTop = santaActive ? 0.72
      : ((uHat == 3) ? 0.56
      : ((uHat == 4) ? 0.62
      : ((uHat == 5) ? 0.68
      : ((uHat == 2) ? 0.74 : 0.72))));
    float stemClearX = santaActive ? 0.54
      : ((uHat == 3) ? 0.0
      : ((uHat == 5) ? 0.44
      : ((uHat == 2) ? 0.74
      : ((uHat == 0) ? 0.62 : 0.48))));
    res = mapRainLeafUmbrella(res, q, umbTop, stemClearX, rig.hatBounce, sMin, t);
  }
#else
  vec2 res = vec2(sdMongleBody(q, uShape) * sMin, 0.0);
  if (uBaseId == 5) {
    // 방울이 옆을 맴도는 진주는 몸 실루엣과 독립된 장식이다.
    float bob = sin(t * 2.7 + 0.8) * 0.032;
    float drop = sdSphere(q - vec3(0.54, 0.16 + bob, 0.08), 0.058);
    res = opU(res, vec2(drop * sMin, 10.0));
  }
  bool santaActive = (uRole == 0 && uGiftHat < 0 && uSnowWeather > 0.02);
  if (santaActive) {
    float topY = shapeCrownY(uShape);
    float santaPop = smoothstep(0.02, 0.45, clamp(uSnowWeather, 0.0, 1.0));
    res = mapSantaHat(res, q - vec3(0.0, topY - 0.04, 0.0), rig.hatBounce, sMin, t, santaPop);
  }
  if (uGiftHat == 6) {
    // GLB 모자가 기본 모자와 안테나를 대신한다.
  } else if (!santaActive && uGiftHat >= 0 && uGiftHat != 3) {
    // 사령관 선물 모자 착용 (제독모·황금 왕관·탐험가 모자·들꽃 화관)
    float topY = shapeCrownY(uShape);
    float giftY = (uGiftHat == 1) ? (topY + 0.01) : ((uGiftHat == 4) ? (topY - 0.01) : (topY - 0.03));
    res = mapAdmiralHats(res, q - vec3(0.0, giftY, 0.0), rig.hatBounce, sMin, uGiftHat);
  } else if (uRole == 0 && (uGiftHat < 0 || uGiftHat == 3)) {
    float charmBob = sin(t * 2.35) * 0.028;
    vec3 sp = q - ${COMMODORE_MARK.actor.at};
    sp.yz = rot2(0.06 + sin(t * 1.8) * 0.04) * sp.yz;
    sp.xz = rot2(-0.22 + cos(t * 1.6) * 0.05) * sp.xz;
    // 솜털 캐릭터와 어우러지는 은은한 소형 별빛 참 + 미세 위성 반짝임(mId 10은 호버 외곽선 번짐 제외)
    float charm = sdEllipsoid(sp, ${COMMODORE_MARK.actor.size});
    vec3 mp = sp - vec3(-0.115, 0.095 + sin(t * 3.1 + 1.2) * 0.018, -0.02);
    float mote = sdSphere(mp, 0.026);
    res = opU(res, vec2(charm * sMin, 4.0));
    res = opU(res, vec2(mote * sMin, 10.0));
  } else if (uRole == 1) {
    float topY = shapeCrownY(uShape);
    vec3 tip = vec3(sin(t * 3.0) * 0.04, topY + 0.27 + rig.hatBounce * 0.5, 0.0);
    res = opU(res, vec2(sdCapsule(q, vec3(0.0, topY - 0.06, 0.0), tip, 0.032) * sMin, 5.0));
    res = opU(res, vec2(sdSphere(q - tip, 0.115) * sMin, 6.0));
  }

  res = applyActivityProps(res, q, sMin, t);

  if (uRainUmbrella > 0.02) {
    float topY = shapeCrownY(uShape);
    bool hasGiftHat = (!santaActive && uGiftHat >= 0 && uGiftHat != 3);
    float umbTop = santaActive
      ? min(topY + 0.24, 0.72)
      : (hasGiftHat
        ? ((uGiftHat == 4) ? (topY + 0.14) : ((uGiftHat == 2) ? min(topY + 0.26, 0.74) : min(topY + 0.24, 0.72)))
        : ((uRole == 1) ? min(topY + 0.24, 0.72) : (topY + 0.06)));
    float stemClearX = santaActive
      ? 0.54
      : (hasGiftHat
        ? ((uGiftHat == 2) ? 0.74 : ((uGiftHat == 0) ? 0.62 : 0.48))
        : ((uRole == 1) ? 0.28 : 0.0));
    res = mapRainLeafUmbrella(res, q, umbTop, stemClearX, rig.hatBounce, sMin, t);
  }
#endif
  if (uCape != 3) {
    vec3 cloth = q - vec3(0.0, 0.0, uCapeOffset);
    res = opU(res, vec2(sdStarlightCape(cloth, t, rig) * sMin, 9.0));
  }
  return res;
}
#endif

${TO_LINEAR_GLSL}
#ifdef ADMIRAL_CONSOLE_AURA
uniform float uAuraGain;
${ADMIRAL_STATE_AURA_GLSL}
#endif

vec3 plushColorAt(vec3 q, bool isWing) {
  vec3 col = uBaseCol;
#if ACTOR_KIND == 2
${ADMIRAL_COAT_GLSL}#elif ACTOR_KIND == 1
${QUAKER_COAT_GLSL}#else
  if (isWing) {
    col = mix(col, vec3(0.14, 0.14, 0.20), 0.16);
  }
#endif
  return col;
}

// 솜뭉치 결은 몸을 따라 휘고, 그 위의 짧은 섬유는 같은 방향으로 눕는다.
// 광원 접선 방향의 높이 차만 구하면 3축 노멀 차분 없이도 결의 명암을 낼 수 있다.
float plushNap(vec3 q, vec3 n, vec3 light, float camDist, float eyeMask) {
  if (camDist >= 24.0) return 1.0;
  vec3 tangent = light - n * dot(n, light);
  vec3 tuft = vec3(q.x + 0.32 * q.y * q.z, q.y, q.z - 0.32 * q.y * q.x);
#if ACTOR_KIND == 2
  const vec3 pile = vec3(32.0, 24.0, 32.0);
  const float depth = 0.65;
#elif ACTOR_KIND == 1
  const vec3 pile = vec3(27.0, 13.0, 27.0);
  const float depth = 0.90;
#else
  const vec3 pile = vec3(23.0, 17.0, 23.0);
  const float depth = 1.0;
#endif
  float tuftHeight = noise3(tuft * pile);
  float relief = tuftHeight - noise3(tuft * pile + tangent * 0.38);
  // 작은 컴패니언에서는 점으로 튀는 잔섬유보다 폭넓은 솜결이 먼저 보이게 한다.
  float distanceInBodies = camDist / max(uCharScale, 0.01);
  float detail = (tuftHeight - 0.5) * 0.14 + relief * 0.38;
  if (distanceInBodies < 16.0) {
    float lint = noise3(tuft * vec3(82.0, 46.0, 82.0)) - 0.5;
    detail += lint * 0.13 * (1.0 - smoothstep(6.0, 16.0, distanceInBodies));
  }
  float fade = 1.0 - smoothstep(12.0, 24.0, camDist);
  return 1.0 + detail * depth * (1.0 - eyeMask) * fade;
}

vec3 worldToLocalPos(vec3 wp) {
  vec3 d = (wp - uCharCenter) / uCharScale;
  float c = cos(uCharYaw), s = sin(uCharYaw);
  return vec3(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
}
vec3 localToWorldPos(vec3 lp) {
  float c = cos(uCharYaw), s = sin(uCharYaw);
  vec3 r = vec3(lp.x * c + lp.z * s, lp.y, -lp.x * s + lp.z * c);
  return uCharCenter + r * uCharScale;
}
vec3 worldToLocalDir(vec3 wd) {
  float c = cos(uCharYaw), s = sin(uCharYaw);
  return normalize(vec3(wd.x * c - wd.z * s, wd.y, wd.x * s + wd.z * c));
}

void main() {
  vec3 ro = worldToLocalPos(cameraPosition);
  vec3 pFrag = worldToLocalPos(vWorldPos);
  vec3 rd = normalize(pFrag - ro);

  float sphereR = uBoundRad - 0.02;
  float b = dot(ro, rd);
  float c = dot(ro, ro) - sphereR * sphereR;
  float disc = b * b - c;
  if (disc < 0.0) discard;

  float tStart = max(0.0, -b - sqrt(disc));
  float tEnd = -b + sqrt(disc);
  float camDist = length(ro) * uCharScale;
  int maxSteps = (camDist > 26.0) ? 28 : 52;
  float minStep = (camDist > 26.0) ? 0.014 : 0.008;
  AnimRig rig = unpackAnimRig();
  float tAnim = uTime + uPhase;

  float t = tStart;
  float hitMat = -1.0;
  float tHit = tEnd;
  float minPlushD = 9.9;
  float minPlushT = tStart;
  float minOutlineD = 9.9;
  float minOutlineT = tStart;
  float minOutlineMat = -1.0;
  vec3 hitP = vec3(0.0);
  vec3 N = vec3(0.0, 0.0, 1.0);

  // 단일 mapScene 호출 루프: phase 0=레이마칭(최대 52), 1=사면체 노멀(4)
  int phase = 0;
  int stepIdx = 0;
  int maxIter = maxSteps + 4 + min(uLoopZero, 0);
  for (int iter = 0; iter < 56; iter++) {
    if (iter >= maxIter) break;
    vec3 evalP = vec3(0.0);
    vec3 tetE = vec3(0.0);
    if (phase == 0) {
      evalP = ro + rd * t;
    } else if (phase == 1) {
      tetE = 0.003 * (2.0 * vec3(float(((stepIdx + 3) >> 1) & 1), float((stepIdx >> 1) & 1), float(stepIdx & 1)) - 1.0);
      evalP = hitP + tetE;
    } else {
      break;
    }

#if ACTOR_KIND == 2
    vec3 h = mapScene(evalP, rig);
#else
    vec2 h = mapScene(evalP, rig);
#endif

    if (phase == 0) {
      if (h.y != 10.0 && h.x < minOutlineD) {
        minOutlineD = h.x;
        minOutlineT = t;
        minOutlineMat = h.y;
      }
#if ACTOR_KIND == 2
      if (h.z < minPlushD) {
        minPlushD = h.z;
        minPlushT = t;
      }
#else
      if ((h.y == 0.0 || h.y == 7.0) && h.x < minPlushD) {
        minPlushD = h.x;
        minPlushT = t;
      }
#endif
      bool doneRay = false;
      if (h.x < 0.0028) {
        hitMat = h.y;
        tHit = t;
        hitP = evalP;
        doneRay = true;
      } else {
        t += max(h.x * 0.88, minStep);
        stepIdx++;
        if (t > tEnd || stepIdx >= maxSteps) doneRay = true;
      }
      if (doneRay) {
        stepIdx = 0;
        if (hitMat >= 0.0) {
          N = vec3(0.0);
          phase = 1;
        } else {
          phase = 2;
        }
      }
    } else if (phase == 1) {
      N += tetE * h.x;
      stepIdx++;
      if (stepIdx >= 4) {
        N = normalize(N);
        phase = 2;
      }
    }
  }

  vec3 L1 = worldToLocalDir(uWorldLightDir);
  vec3 Lw = worldToLocalDir(uWarmLightDir);
  vec3 V = -rd;
  float nightAmt = clamp(uSceneNight, 0.0, 1.0);
  float warmAmt = clamp(uWarmLightStrength, 0.0, 1.0);
  float snowAmt = clamp(uSnowWeather, 0.0, 1.0);
  vec3 amberRimCol = vec3(1.0, 0.64, 0.24);
  vec3 coreCol = vec3(0.0);
  vec3 emissiveCol = vec3(0.0);
  float coreAlpha = 0.0;
  float grazeMask = 1.0;

  // 챙 아래 눌린 솜결과 접촉 음영이 모자의 2차 움직임을 함께 따라간다.
#if ACTOR_KIND == 2
  bool covered = uHat != 3;
  float brimY = 0.42 + rig.hatBounce;
#elif ACTOR_KIND == 1
  bool covered = uHat != 3;
  float brimY = 0.42 + rig.hatBounce;
#else
  bool covered = (uGiftHat >= 0 && uGiftHat != 3) || (uRole == 0 && uGiftHat < 0 && snowAmt > 0.02);
  float brimY = shapeCrownY(uShape) + 0.04 + rig.hatBounce;
#endif

  if (hitMat >= 0.0) {
    vec3 p = hitP;
    vec3 q = toLocal(p, rig);
    int mId = int(hitMat + 0.5);

#if ACTOR_KIND == 2
    if (mId == 11) {
      // 별빛 제독: 사령관들과 재질 톤을 맞추되 과하지 않게 절제한 은은한 벨벳·솜털 림 셰이딩
      vec3 nLoc = toPoseDir(N, rig);

      vec3 starAlbedo = plushColorAt(q, false);

      // 슈퍼마리오 스타 시그니처 세로로 길쭉한 검은 타원 눈(| |) + 5종 표정 + 복숭아 볼터치
      float eyeMask = 0.0;
      float eyeGlint = 0.0;
      if (q.z > 0.08 && nLoc.z > 0.16) {
        float frontFade = smoothstep(0.16, 0.36, nLoc.z);
        int expr = rig.exprMode;
        float blushAmt = clamp(max(max(uBlush, rig.blushAdd), (expr == 1) ? ${FACE.happyBlush} : 0.0), 0.0, 1.0);
        float eyeY = 0.04;
        vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift * 0.58;
        vec2 eL = ep - vec2(-0.132, 0.0);
        vec2 eR = ep - vec2( 0.132, 0.0);
        if (expr == 5) {
          float dWink = min(sdRoundedBox2(eL, vec2(0.044, ${FACE.winkEye}), 0.042), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dWink)) * frontFade;
          eyeGlint = (1.0 - smoothstep(0.015, 0.027, length(eL - vec2(-0.009, 0.056)))) * eyeMask;
        } else if (expr == 1) {
          // happy (^ ^ 반달 웃는 눈)
          float dArc = min(sdHappyEyeArc(eL), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dArc)) * frontFade;
        } else if (expr == 2) {
          // sleepy (- - 감은 눈)
          float dSlp = min(sdSleepyEyeLine(eL), sdSleepyEyeLine(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dSlp)) * frontFade;
        } else if (expr == 3) {
          // surprised (◉ ◉ 크게 뜬 반짝 눈)
          float dEye = min(length(eL), length(eR)) - 0.096;
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float g1 = 1.0 - smoothstep(0.022, 0.036, length(nearE - vec2(-0.022, 0.032)));
          float g2 = 1.0 - smoothstep(0.011, 0.020, length(nearE - vec2(0.024, -0.024)));
          eyeGlint = clamp(g1 + g2 * 0.85, 0.0, 1.0) * eyeMask;
        } else if (expr == 4) {
          // focused (집중 눈)
          float dEyeL = max(sdRoundedBox2(eL, vec2(0.046, 0.112), 0.044), eL.y - (0.042 - eL.x * 0.30));
          float dEyeR = max(sdRoundedBox2(eR, vec2(0.046, 0.112), 0.044), eR.y - (0.042 + eR.x * 0.30));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dEyeL, dEyeR))) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          eyeGlint = (1.0 - smoothstep(0.014, 0.024, length(nearE - vec2(-0.010, 0.012)))) * eyeMask;
        } else {
          // normal (슈퍼마리오 스타 시그니처 세로 길쭉 검은 타원 눈 | | + 상단 하얀 하이라이트)
          float hE = max(0.015, 0.128 * rig.eyeBlink);
          float dEye = min(sdRoundedBox2(eL, vec2(0.044, hE), 0.042),
                           sdRoundedBox2(eR, vec2(0.044, hE), 0.042));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float gTop = 1.0 - smoothstep(0.015, 0.027, length(nearE - vec2(-0.009, 0.056 * rig.eyeBlink)));
          eyeGlint = gTop * eyeMask;
        }
        float finalBlush = max(${FACE.minBlush}, blushAmt * ${FACE.blushGain});
        float bM = min(
          length((q.xy - vec2(-0.240, eyeY - 0.105)) / vec2(0.092, 0.052)),
          length((q.xy - vec2( 0.240, eyeY - 0.105)) / vec2(0.092, 0.052))
        );
        starAlbedo = mix(starAlbedo, vec3(0.99, 0.56, 0.54), (1.0 - smoothstep(0.20, 1.0, bM)) * finalBlush * frontFade);
      }

      grazeMask = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.55) * 0.58 * (1.0 - eyeMask);

      vec3 baseLin = toLinear(starAlbedo);
      float diff = clamp((dot(N, L1) + 0.42) / 1.42, 0.0, 1.0);
      vec3 H1 = normalize(L1 + V);
      float eyeSpec = pow(max(dot(N, H1), 0.0), 26.0);
      float velvet = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.4);

      vec3 deepPlush = pow(max(baseLin, vec3(0.002)), vec3(1.34)) * 0.20;
      vec3 warmShadow = mix(deepPlush, baseLin * vec3(0.54, 0.43, 0.34), 0.55);
      vec3 litCol = baseLin * 1.08 + vec3(0.020);
      coreCol = mix(warmShadow, litCol, pow(diff, 1.02));
      // 별 끝은 빛을 머금은 솜처럼, 안쪽 굴곡은 본래의 따뜻한 색을 남긴다.
      float cushion = smoothstep(0.28, 0.68, length(q.xy));
      coreCol += mix(baseLin, vec3(1.0, 0.94, 0.78), 0.36) * velvet * (0.23 + 0.24 * diff);
      coreCol += baseLin * vec3(0.15, 0.10, 0.06) * cushion * (1.0 - diff);
      coreCol *= plushNap(q, nLoc, toPoseDir(L1, rig), camDist, eyeMask);
      if (nightAmt > 0.005) {
        // 야간 환경광 정제: 낮처럼 균일 자체 발광하지 않도록 밝기를 누르고 밤하늘 쿨 앰비언트를 은은히 보강
        float skyUp = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        coreCol *= mix(1.0, 0.54 + 0.12 * skyUp, nightAmt);
        vec3 coolSkyAmb = mix(baseLin, vec3(0.30, 0.46, 0.78), 0.48);
        coreCol += coolSkyAmb * (0.045 + 0.085 * skyUp) * nightAmt * (1.0 - eyeMask);
      }
      if (warmAmt > 0.005) {
        // 근접 등불·모닥불 방향의 은은한 호박빛 반사광과 실루엣 림
        float warmDot = dot(N, Lw);
        float warmWrap = pow(clamp(warmDot * 0.62 + 0.38, 0.0, 1.0), 1.35);
        float warmRim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.15) * smoothstep(-0.22, 0.68, warmDot);
        coreCol += baseLin * amberRimCol * warmWrap * 0.34 * warmAmt * (1.0 - eyeMask);
        emissiveCol += amberRimCol * warmRim * 0.32 * warmAmt * (1.0 - eyeMask);
      }
      if (snowAmt > 0.01) {
        // 눈 날씨 상단 솜결 은은한 서리 베일 + 미세 서리 결정 반짝임 (블룸 임계치 미만)
        float frostUp = smoothstep(0.26, 0.88, N.y) * snowAmt * (1.0 - eyeMask);
        vec3 frostVeil = mix(vec3(0.76, 0.85, 0.96), vec3(0.28, 0.42, 0.64), nightAmt);
        coreCol = mix(coreCol, frostVeil, frostUp * 0.16);
        if (camDist < 24.0 && frostUp > 0.02) {
          float fGrain = smoothstep(0.75, 0.95, noise3(q * 36.0));
          float fTwinkle = 0.42 + 0.58 * (sin(tAnim * 3.1 + noise3(q * 24.0) * 16.0) * 0.5 + 0.5);
          emissiveCol += vec3(0.78, 0.90, 1.0) * fGrain * fTwinkle * frostUp * (0.45 + 0.55 * velvet) * mix(0.36, 0.32, nightAmt);
        }
      }
      if (rig.auraBoost > 0.001) {
        // 별빛 비행 · 화이팅 충전 · 회오리 상승 · 유성 급강하 황금 에너지 림/오라 글로우
        float pulseSpd = (uWorldAnim == 17 || uWorldAnim == 21) ? 14.0 : 6.2;
        float auraPulse = 0.88 + 0.14 * sin(tAnim * pulseSpd);
#ifdef ADMIRAL_CONSOLE_AURA
        coreCol += admiralStateAura(max(uAdmiralState, 0), 0) * (0.14 * rig.auraBoost + velvet * (0.72 * rig.auraBoost)) * auraPulse * (1.0 - eyeMask);
#else
        coreCol += vec3(1.0, 0.89, 0.38) * (0.24 * rig.auraBoost + velvet * (0.96 * rig.auraBoost)) * auraPulse;
#endif
      }
      float ng = clamp(uNightGlow, 0.0, 1.0);
      if (ng > 0.01) {
        // 야간 별빛 제독 자체 발광을 은은하게 절제(평면 발광 억제, 달빛 방향 림만 부드럽게 유지)
        float nightPulse = 0.94 + 0.06 * sin(tAnim * 3.1);
        float skyUpNg = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        float moonMask = smoothstep(-0.20, 0.70, dot(N, L1)) * 0.55 + 0.45 * skyUpNg;
        vec3 warmStar = vec3(1.0, 0.88, 0.56);
        emissiveCol += (baseLin * 0.014 + warmStar * (0.008 + velvet * 0.125 * moonMask)) * ng * nightPulse * (1.0 - eyeMask);
      }

      if (eyeMask > 0.001) {
        vec3 eyeGloss = vec3(0.012, 0.012, 0.022) + vec3(0.28) * eyeSpec * 0.28;
        eyeGloss = mix(eyeGloss, vec3(1.12, 1.11, 1.08) * mix(1.0, 0.90, nightAmt), eyeGlint);
        coreCol = mix(coreCol, eyeGloss, eyeMask);
      }
    } else
#else
    if (mId == 0 || mId == 7) {
      bool isWing = (mId == 7);
      vec3 pCol = plushColorAt(q, isWing);
      grazeMask = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.5) * 0.78;

      vec3 nLoc = toPoseDir(N, rig);

      float eyeMask = 0.0;
      float eyeGlint = 0.0;
      if (!isWing && q.z > 0.08 && nLoc.z > 0.14) {
        float frontFade = smoothstep(0.14, 0.34, nLoc.z);
        int expr = rig.exprMode;
        float blushAmt = clamp(max(max(uBlush, rig.blushAdd), (expr == 1) ? 0.78 : 0.0), 0.0, 1.0);
#if ACTOR_KIND == 1
        vec3 pq = q - vec3(0.0, 0.08, 0.0);
        vec2 ep = pq.xy - vec2(0.0, -0.015) - rig.eyeShift * 0.55;
        vec2 eL = vec2(ep.x + 0.185, ep.y);
        vec2 eR = vec2(ep.x - 0.185, ep.y);
        if (expr == 1) {
          // happy (^ ^ 반달 웃는 눈)
          float dArc = min(sdHappyEyeArc(eL), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dArc)) * frontFade;
        } else if (expr == 2) {
          // sleepy (- - 평온히 감은 눈)
          float dSlp = min(sdSleepyEyeLine(eL), sdSleepyEyeLine(eR));
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dSlp)) * frontFade;
        } else if (expr == 3) {
          // surprised (◉ ◉ 크게 뜬 반짝 눈)
          float dRing = min(length(eL), length(eR)) - 0.128;
          float dPupil = min(length(eL), length(eR)) - 0.104;
          pCol = mix(pCol, vec3(0.98, 0.98, 0.96), (1.0 - smoothstep(-0.008, 0.008, dRing)) * frontFade);
          eyeMask = (1.0 - smoothstep(-0.008, 0.008, dPupil)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float g1 = 1.0 - smoothstep(0.026, 0.040, length(nearE - vec2(-0.032, 0.034)));
          float g2 = 1.0 - smoothstep(0.012, 0.022, length(nearE - vec2(0.034, -0.028)));
          eyeGlint = clamp(g1 + g2 * 0.85, 0.0, 1.0) * eyeMask;
        } else if (expr == 4) {
          // focused (작업 집중 눈 — 살짝 내린 윗눈꺼풀)
          float dRing = min(length(eL), length(eR)) - 0.108;
          float dPupil = min(length(eL), length(eR)) - 0.088;
          float browCutL = eL.y - (0.026 - eL.x * 0.24);
          float browCutR = eR.y - (0.026 + eR.x * 0.24);
          float browCut = (length(eL) < length(eR)) ? browCutL : browCutR;
          dRing = max(dRing, browCut);
          dPupil = max(dPupil, browCut);
          pCol = mix(pCol, vec3(0.97, 0.97, 0.95), (1.0 - smoothstep(-0.008, 0.008, dRing)) * frontFade);
          eyeMask = (1.0 - smoothstep(-0.008, 0.008, dPupil)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          eyeGlint = (1.0 - smoothstep(0.018, 0.030, length(nearE - vec2(-0.024, 0.006)))) * eyeMask;
        } else {
          // normal (기본 둥근 눈 + 자연 깜빡임)
          vec2 eLb = vec2(eL.x, eL.y / max(rig.eyeBlink, 0.10));
          vec2 eRb = vec2(eR.x, eR.y / max(rig.eyeBlink, 0.10));
          float dRing = min(length(eLb), length(eRb)) - 0.112;
          float dPupil = min(length(eLb), length(eRb)) - 0.090;
          pCol = mix(pCol, vec3(0.97, 0.97, 0.95), (1.0 - smoothstep(-0.008, 0.008, dRing)) * frontFade);
          eyeMask = (1.0 - smoothstep(-0.008, 0.008, dPupil)) * frontFade;
          vec2 nearE = (length(eLb) < length(eRb)) ? eLb : eRb;
          eyeGlint = (1.0 - smoothstep(0.022, 0.034, length(nearE - vec2(-0.028, 0.028)))) * eyeMask;
        }
        float baseBlush = (uQuaker != 2) ? 0.44 : 0.0;
        float finalBlush = max(baseBlush, blushAmt * 0.68);
        if (finalBlush > 0.02) {
          float bM = min(
            length((pq.xy - vec2(-0.29, -0.18)) / ${QUAKER_BLUSH_SIZE.actor}),
            length((pq.xy - vec2( 0.29, -0.18)) / ${QUAKER_BLUSH_SIZE.actor})
          );
          pCol = mix(pCol, vec3(0.97, 0.52, 0.62), (1.0 - smoothstep(0.25, 1.0, bM)) * finalBlush * frontFade);
        }
#else
        float eyeY = (uShape == 4) ? -0.10 : (uShape == 9 ? -0.04 : 0.01);
        vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift;
        vec2 eL = ep - vec2(-0.182, 0.0);
        vec2 eR = ep - vec2( 0.182, 0.0);
        if (expr == 1) {
          // happy (^ ^ 반달 웃는 눈)
          float dArc = min(sdHappyEyeArc(eL), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dArc)) * frontFade;
        } else if (expr == 2) {
          // sleepy (- - 감은 눈)
          float dSlp = min(sdSleepyEyeLine(eL), sdSleepyEyeLine(eR));
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dSlp)) * frontFade;
        } else if (expr == 3) {
          // surprised (◉ ◉ 크게 뜬 반짝 눈)
          float dEye = min(length(eL), length(eR)) - 0.106;
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float g1 = 1.0 - smoothstep(0.024, 0.038, length(nearE - vec2(-0.030, 0.032)));
          float g2 = 1.0 - smoothstep(0.012, 0.020, length(nearE - vec2(0.032, -0.026)));
          eyeGlint = clamp(g1 + g2 * 0.80, 0.0, 1.0) * eyeMask;
        } else if (expr == 4) {
          // focused (집중 눈)
          float dEyeL = max(sdRoundedBox2(eL, vec2(0.080, 0.084), 0.068), eL.y - (0.036 - eL.x * 0.22));
          float dEyeR = max(sdRoundedBox2(eR, vec2(0.080, 0.084), 0.068), eR.y - (0.036 + eR.x * 0.22));
          float dEye = min(dEyeL, dEyeR);
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dEye)) * frontFade;
        } else {
          // normal (기본 알약형 눈 + 자연 깜빡임)
          float hE = max(0.018, 0.122 * rig.eyeBlink);
          float dEye = min(sdRoundedBox2(eL, vec2(0.078, hE), 0.074),
                           sdRoundedBox2(eR, vec2(0.078, hE), 0.074));
          eyeMask = (1.0 - smoothstep(-0.008, 0.009, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          eyeGlint = (1.0 - smoothstep(0.016, 0.028, length(nearE - vec2(-0.024, 0.040 * rig.eyeBlink)))) * eyeMask * 0.72;
        }
        if (blushAmt > 0.02) {
          float bM = min(
            length((q.xy - vec2(-0.285, eyeY - 0.135)) / vec2(0.112, 0.066)),
            length((q.xy - vec2( 0.285, eyeY - 0.135)) / vec2(0.112, 0.066))
          );
          pCol = mix(pCol, vec3(0.98, 0.50, 0.62), (1.0 - smoothstep(0.22, 1.0, bM)) * blushAmt * 0.58 * frontFade);
        }
#endif
      }
      grazeMask *= (1.0 - eyeMask);

      vec3 baseLin = toLinear(pCol);
      float diff = clamp((dot(N, L1) + 0.38) / 1.38, 0.0, 1.0);
      // 음영 쪽에도 고유색을 남기고, 볼과 꽃잎처럼 둥근 면을 따라 부드러운 반사광을 감싼다.
      float sky = N.y * 0.5 + 0.5;
      vec3 bounce = mix(vec3(0.23, 0.19, 0.18), vec3(0.22, 0.27, 0.34), sky);
      vec3 hiCol = baseLin * 1.11 + vec3(0.030, 0.027, 0.024);
      coreCol = mix(baseLin * bounce, hiCol, diff * (0.82 + 0.18 * diff));
      // 해를 등져도 짙은 고유색에 눈이 묻히지 않도록 얼굴에만 부드러운 반사광을 더한다.
      float face = smoothstep(0.08, 0.34, q.z) * max(0.0, nLoc.z);
      coreCol += (baseLin * 0.12 + vec3(0.026, 0.022, 0.024)) * face * (1.0 - diff);
      float velvet = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.5);
      vec3 down = mix(baseLin, vec3(1.0, 0.96, 0.90), 0.32);
      coreCol += down * velvet * (0.21 + 0.27 * sky) * mix(1.0, 0.54, nightAmt);
      coreCol *= plushNap(q, nLoc, toPoseDir(L1, rig), camDist, eyeMask);
      if (isWing) coreCol *= 0.88;
      if (nightAmt > 0.005) {
        // 오로라 밤 평면 발광을 누르고 밤하늘 쿨 앰비언트 + 방향성 달빛 림으로 밤 풍경에 자연 동화
        float skyUp = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        coreCol *= mix(1.0, 0.44 + 0.14 * diff + 0.10 * skyUp, nightAmt);
        vec3 coolSkyAmb = mix(baseLin, vec3(0.26, 0.42, 0.74), 0.50);
        coreCol += coolSkyAmb * (0.042 + 0.082 * skyUp) * nightAmt * (1.0 - eyeMask);
        float moonRimMask = smoothstep(-0.18, 0.72, dot(N, L1)) * 0.62 + 0.38 * skyUp;
        vec3 moonRimTint = mix(baseLin, vec3(0.68, 0.80, 1.0), 0.52);
        emissiveCol += moonRimTint * velvet * moonRimMask * 0.09 * nightAmt * (1.0 - eyeMask);
      }
      if (warmAmt > 0.005) {
        // 가까운 등불·모닥불 방향의 은은한 호박빛 반사광과 실루엣 림 (블룸 임계치 미만 유지)
        float warmDot = dot(N, Lw);
        float warmWrap = pow(clamp(warmDot * 0.62 + 0.38, 0.0, 1.0), 1.35);
        float warmRim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.1) * smoothstep(-0.22, 0.68, warmDot);
        coreCol += baseLin * amberRimCol * warmWrap * 0.38 * warmAmt * (1.0 - eyeMask);
        emissiveCol += amberRimCol * warmRim * 0.36 * warmAmt * (1.0 - eyeMask);
      }
      if (snowAmt > 0.01) {
        // 눈 날씨 상단 솜결 은은한 서리 베일 + 미세 서리 결정 반짝임 (블룸 임계치 미만)
        float frostUp = smoothstep(0.24, 0.88, N.y) * snowAmt * (1.0 - eyeMask);
        vec3 frostVeil = mix(vec3(0.76, 0.86, 0.96), vec3(0.26, 0.40, 0.62), nightAmt);
        coreCol = mix(coreCol, frostVeil, frostUp * 0.18);
        if (camDist < 24.0 && frostUp > 0.02) {
          float fGrain = smoothstep(0.74, 0.94, noise3(q * 36.0));
          float fTwinkle = 0.42 + 0.58 * (sin(tAnim * 3.2 + noise3(q * 24.0) * 16.0) * 0.5 + 0.5);
          emissiveCol += vec3(0.80, 0.91, 1.0) * fGrain * fTwinkle * frostUp * (0.45 + 0.55 * velvet) * mix(0.40, 0.34, nightAmt);
        }
      }

      if (eyeMask > 0.001) {
        vec3 eyeCol = (ACTOR_KIND == 1 && uQuaker == 2) ? toLinear(vec3(0.76, 0.30, 0.34)) : vec3(0.012, 0.010, 0.025);
        eyeCol = mix(eyeCol, vec3(1.05) * mix(1.0, 0.90, nightAmt), eyeGlint);
        coreCol = mix(coreCol, eyeCol, eyeMask);
      }
    } else
#endif
    {
      grazeMask = 0.0;
      float wrap = clamp((dot(N, L1) + 0.35) / 1.35, 0.0, 1.0);
      // 장식도 몸통처럼 넓고 낮은 빛을 받는다. 천의 보풀과 금사의 반사광은 적중한 표면에서만 계산한다.
      float edge = 1.0 - clamp(dot(N, V), 0.0, 1.0);
      float rim = edge * edge;
      float spec = pow(max(dot(N, normalize(L1 + V)), 0.0), 16.0);
      if (mId == 2) {
        coreCol = toLinear(vec3(0.11, 0.13, 0.20)) * (0.35 + 0.90 * wrap)
          + vec3(0.048, 0.056, 0.078) * (spec + 0.46 * rim);
      }
      else if (mId == 3) {
        // 흰 제독모·깃털·생각 구름: 그늘은 푸른 회색, 빛은 아이보리로 부드럽게 잇는다.
        coreCol = mix(vec3(0.26, 0.28, 0.34), toLinear(vec3(0.93, 0.92, 0.89)), wrap)
          + vec3(0.085, 0.078, 0.066) * rim;
      }
#if ACTOR_KIND != 2
      else if (mId == 19) {
        // 책등의 접힘은 가운데만 살짝 어둡게. 한쪽 손의 노트는 이 범위 밖에 있다.
        float crease = 1.0 - smoothstep(0.0, 0.050, abs(q.x));
        coreCol = toLinear(vec3(0.94, 0.92, 0.87)) * (0.43 + 0.55 * wrap - 0.12 * crease);
      }
      else if (mId == 20) {
        coreCol = mix(vec3(0.20, 0.42, 0.54), vec3(0.72, 0.88, 0.92), wrap) + vec3(0.11) * rim;
      }
#endif
      else if (mId == 4) {
        vec3 gold = mix(toLinear(vec3(0.42, 0.28, 0.10)), toLinear(vec3(0.94, 0.76, 0.34)), 0.28 + 0.72 * wrap)
          + vec3(0.95, 0.86, 0.56) * (spec * 0.22 + rim * 0.075);
#if ACTOR_KIND == 0
        if (uRole == 0 && (uGiftHat < 0 || uGiftHat == 3)) {
          float charmBob = sin(tAnim * 2.35) * 0.028;
          vec3 sp = q - ${COMMODORE_MARK.actor.at};
          sp.yz = rot2(0.06 + sin(tAnim * 1.8) * 0.04) * sp.yz;
          sp.xz = rot2(-0.22 + cos(tAnim * 1.6) * 0.05) * sp.xz;
          // 사령관 정체성 색(uBaseCol)을 머금은 부드러운 파스텔 참 + 샴페인 골드 테두리·크림 별빛 문양
          float charmRim = rim * 0.90;
          vec3 idCol = toLinear(mix(uBaseCol, vec3(1.0, 0.96, 0.86), 0.34));
          vec3 rimGold = toLinear(vec3(0.98, 0.88, 0.58));
          float rCenter = length(sp.xy);
          float bezel = smoothstep(0.074, 0.098, rCenter);
          vec3 charmCol = mix(idCol * (0.48 + 0.62 * wrap), gold * 0.95, bezel * 0.82);
          charmCol += mix(idCol, rimGold, 0.55) * charmRim * 0.42;
          if (sp.z > 0.01 && rCenter < 0.095) {
            float sm = 1.0 - smoothstep(-0.008, 0.008, sdStar5_2D(vec2(sp.x, -sp.y), 0.056, 0.44));
            vec3 starCream = toLinear(vec3(1.0, 0.97, 0.88));
            charmCol = mix(charmCol, starCream * (0.86 + 0.24 * wrap), sm * 0.88);
          }
          float charmPulse = 0.92 + 0.08 * sin(tAnim * 2.6);
          emissiveCol += mix(idCol, rimGold, 0.48) * (0.14 + charmRim * 0.22) * charmPulse * (0.72 + clamp(uSceneNight, 0.0, 1.0) * 0.35);
          gold = charmCol;
        }
#endif
        coreCol = gold;
      }
      else if (mId == 5) coreCol = toLinear(vec3(0.16, 0.20, 0.32)) * (0.35 + 0.82 * wrap) + vec3(0.035, 0.046, 0.082) * rim;
      else if (mId == 6) {
#if ACTOR_KIND == 0
        float antennaBoost = (uRole == 1 && (uGiftHat < 0 || uGiftHat >= 3)) ? 1.25 : 1.0;
#else
        float antennaBoost = 1.0;
#endif
        coreCol = toLinear((ACTOR_KIND == 1) ? vec3(0.97, 0.67, 0.30) : vec3(1.0, 0.88, 0.34)) * (0.45 + 0.70 * wrap) * antennaBoost;
      }
      else if (mId == 8) {
        coreCol = toLinear(vec3(0.54, 0.33, 0.17)) * (0.36 + 0.80 * wrap)
          + vec3(0.35, 0.22, 0.10) * (spec * 0.09 + rim * 0.18);
      }
      else if (mId == 9) {
        // 4종 벨벳/오로라 미니 망토 (0=별빛 딥네이비 · 1=영웅 진홍 · 2=숲 에메랄드 · 4=오로라 별빛)
        // 망토 곡면 UV에 맞춘 절차적 별·자수 문양 + 부드러운 주름 천 음영
        vec3 nLocC = toPoseDir(N, rig);

        CapeDrape cape = capeDrape(q.y, clamp(rig.supermanPose, 0.0, 1.0));
        float capeSpan = max(-0.09 - cape.hemY, 0.18);
        float capeU = clamp((-0.09 - q.y) / capeSpan, 0.0, 1.0);
        float capeV = q.x / cape.halfW;
        float capeRim = rim * 0.88;
        vec3 baseCloth = (uCape == 1)
          ? vec3(0.66, 0.11, 0.16)
          : (uCape == 2 ? vec3(0.11, 0.37, 0.22) : vec3(0.10, 0.14, 0.33));
        vec3 rimTint = (uCape == 1)
          ? vec3(0.96, 0.48, 0.36)
          : (uCape == 2 ? vec3(0.42, 0.82, 0.54) : vec3(0.40, 0.50, 0.90));
        if (uCape == 4) {
          // 오로라 별빛 망토: 시안 → 딥 바이올렛 → 별빛 골드 주간/야간 고대비 흐르는 오로라 쉬머
          float rawWave = 0.5 + 0.5 * sin(q.y * 5.6 + q.x * 3.4 - tAnim * 2.1 + sin(q.x * 5.8 + tAnim * 1.4) * 0.85);
          float aurWave = smoothstep(0.14, 0.86, rawWave);
          float aurGold = smoothstep(0.56, 0.96, 0.5 + 0.5 * cos(q.y * 4.6 - q.x * 3.8 + tAnim * 1.6));
          vec3 aurCyan = vec3(0.08, 0.92, 0.98);
          vec3 aurViolet = vec3(0.46, 0.22, 0.94);
          vec3 aurStar = vec3(1.0, 0.88, 0.34);
          baseCloth = mix(mix(aurCyan, aurViolet, aurWave), aurStar, aurGold * 0.58);
          rimTint = mix(aurCyan, aurStar, aurWave);
          emissiveCol += toLinear(baseCloth) * (0.16 + capeRim * 0.32) * (0.60 + clamp(uNightGlow, 0.0, 1.0) * 0.40);
        }

        // 부드러운 천 드레이프 주름 음영 + 근접 직조 벨벳 결
        float pleat = sin(capeV * 9.0 + sin(tAnim * 2.0 - capeU * 2.8) * 0.32) * smoothstep(0.08, 0.55, capeU);
        float clothWrap = clamp(wrap + pleat * 0.08, 0.0, 1.0);
        float clothWeave = 1.0 + clothNap(vec3(capeV * 21.0, capeU * 18.0, 0.0), camDist) * 0.12;
        vec3 capeVelvet = toLinear(baseCloth) * (0.34 + 0.74 * clothWrap) * clothWeave
          + toLinear(rimTint) * capeRim * (0.24 + 0.08 * clothWrap);

        // 등 바깥면 마스크 및 거리 기반 해석적 안티앨리어싱 자수 이중 금줄 트림 (비균일 분기 fwidth 아티팩트 방지)
        float backFace = smoothstep(-0.12, 0.28, -nLocC.z) * smoothstep(0.14, 0.26, -q.z);
        float pxScale = clamp((camDist / max(uCharScale, 0.25)) * 0.0011, 0.0016, 0.012);
        float aaU = clamp(pxScale / max(capeSpan, 0.22), 0.0035, 0.024);
        float outerTrimW = (uCape == 1) ? ${CAPE.heroTrim} : ${CAPE.trim};
        float outerTrim = smoothstep(1.0 - outerTrimW - aaU, 1.0 - outerTrimW + aaU, capeU);
        float pipeDist = abs(capeU - (1.0 - outerTrimW - 0.052));
        float innerPipe = 1.0 - smoothstep(0.012 - aaU * 0.65, 0.012 + aaU * 0.65, pipeDist);
        float goldTrim = clamp(outerTrim + innerPipe * 0.88, 0.0, 1.0) * smoothstep(0.16, 0.28, -q.z);

        // 등 중앙 5각 별 문양 + 가느다란 자수 링 + 좌우 4각 별자리 반짝임 (근접 번짐 제거)
        vec2 stP = vec2(capeV * 0.31, (0.48 - capeU) * 0.44);
        float starR = (uCape == 1) ? 0.118 : 0.106;
        float dBackStar = sdStar5_2D(stP, starR, (uCape == 2) ? 0.50 : 0.44);
        float aaStar = max(pxScale * 0.95, 0.0018);
        float backStarMask = (1.0 - smoothstep(-aaStar, aaStar, dBackStar)) * backFace;
        float starInnerHi = (1.0 - smoothstep(-0.022, -0.003, dBackStar)) * backStarMask;

        float dRing = abs(length(stP) - (starR + 0.032)) - 0.0042;
        float aaRing = max(pxScale * 0.95, 0.0018);
        float ringMask = (1.0 - smoothstep(-aaRing, aaRing, dRing)) * backFace * ((uCape == 1) ? 0.50 : 0.68);
        float starEdgeGlow = (1.0 - smoothstep(0.0, 0.022, max(dBackStar, 0.0))) * backFace * 0.11;

        vec2 s1 = abs(vec2(abs(stP.x) - 0.172, stP.y - 0.068));
        float dSpark1 = min(max(s1.x * 2.6 + s1.y, s1.y * 0.65), max(s1.y * 2.6 + s1.x, s1.x * 0.65)) - 0.028;
        float aaSp1 = max(pxScale * 1.15, 0.0020);
        float tw1 = 0.80 + 0.20 * sin(tAnim * 3.6 + 0.5);
        float spark1 = (1.0 - smoothstep(-aaSp1, aaSp1, dSpark1)) * tw1;

        vec2 s2 = abs(vec2(abs(stP.x) - 0.186, stP.y + 0.088));
        float dSpark2 = min(max(s2.x * 2.6 + s2.y, s2.y * 0.65), max(s2.y * 2.6 + s2.x, s2.x * 0.65)) - 0.021;
        float aaSp2 = max(pxScale * 1.15, 0.0020);
        float tw2 = 0.80 + 0.20 * sin(tAnim * 3.1 + 2.4);
        float spark2 = (1.0 - smoothstep(-aaSp2, aaSp2, dSpark2)) * tw2;

        float sparks = clamp(spark1 + spark2, 0.0, 1.0) * backFace * ((uCape == 1) ? 0.45 : 0.92);

        vec3 goldBase = toLinear(vec3(0.96, 0.78, 0.26)) * (0.54 + 0.56 * clothWrap)
          + vec3(0.95, 0.86, 0.52) * spec * 0.18;
        vec3 goldEmbossed = goldBase * (0.94 + 0.16 * starInnerHi) * clothWeave;
        vec3 sparkCol = toLinear((uCape == 2) ? vec3(0.76, 0.96, 0.58) : vec3(0.99, 0.88, 0.48))
          * (0.64 + 0.46 * clothWrap);

        coreCol = capeVelvet + sparkCol * starEdgeGlow;
        coreCol = mix(coreCol, sparkCol, clamp(max(ringMask * 0.75, sparks), 0.0, 1.0));
        coreCol = mix(coreCol, goldEmbossed, clamp(max(goldTrim, backStarMask), 0.0, 1.0));
      }
      else if (mId == 10) {
        // 부유 별빛 반짝임 입자 (제독 모자 없음 궤도 입자 + 사령관 소형 참 위성 반짝임 공용, 호버 외곽선 제외)
        float pulse = 0.92 + 0.12 * sin(tAnim * 3.4);
#if ACTOR_KIND == 2
        vec3 moteBase = vec3(1.0, 0.90, 0.42);
#else
        vec3 moteBase = mix(vec3(1.0, 0.95, 0.76), uBaseCol, 0.36);
#endif
        vec3 starGold = toLinear(moteBase) * (0.78 + 0.34 * wrap) * pulse
          + vec3(1.0, 0.96, 0.80) * spec * 0.25;
        coreCol = starGold;
        float ngMote = max(clamp(uNightGlow, 0.0, 1.0), clamp(uSceneNight, 0.0, 1.0) * 0.75);
        if (ngMote > 0.01) {
          emissiveCol += toLinear(moteBase) * 0.38 * ngMote * pulse;
        }
      }
      else if (mId == 12) {
        // 우천 시 초록 연잎 우산 캐노피: 잎맥 하이라이트 + 빗물 광택 + 반투명 라임 림
        vec2 leafP = q.xz + vec2(0.0, 0.03);
        float vein = smoothstep(0.42, 0.98, leafWave(leafP)) * smoothstep(0.01, 0.14, dot(leafP, leafP));
        vec3 leafDark = toLinear(vec3(0.20, 0.52, 0.24));
        vec3 leafBright = toLinear(vec3(0.42, 0.76, 0.32));
        vec3 leafCol = mix(leafDark, leafBright, 0.35 + 0.50 * wrap + 0.15 * vein);
        coreCol = leafCol + toLinear(vec3(0.68, 0.92, 0.42)) * rim * 0.24 + vec3(0.82, 0.94, 0.86) * spec * 0.16;
      }
      else if (mId == 13) {
        // 우천 시 연잎 우산 줄기 & 들꽃 화관 세이지 초록 덩굴
        coreCol = toLinear(vec3(0.28, 0.56, 0.27)) * (0.44 + 0.64 * wrap) + toLinear(vec3(0.62, 0.84, 0.44)) * rim * 0.14;
      }
      else if (mId == 14) {
        // 지브리 들꽃 화관 8송이 파스텔 꽃잎 (은은한 수채화 톤 + 햇살 림)
        int octant = abs(q.z) > abs(q.x) ? 1 : 0;
        int flIdx = q.z < 0.0 ? (q.x < 0.0 ? octant : 3 - octant) : (q.x < 0.0 ? 7 - octant : 4 + octant);
        vec3 flCol = (flIdx == 0) ? vec3(0.98, 0.68, 0.80)
          : ((flIdx == 1) ? vec3(0.99, 0.91, 0.52)
          : ((flIdx == 2) ? vec3(0.62, 0.86, 0.98)
          : ((flIdx == 3) ? vec3(0.99, 0.97, 0.91)
          : ((flIdx == 4) ? vec3(0.80, 0.70, 0.98)
          : ((flIdx == 5) ? vec3(0.99, 0.74, 0.64)
          : ((flIdx == 6) ? vec3(0.98, 0.95, 0.82)
          : vec3(0.94, 0.66, 0.74)))))));
        coreCol = toLinear(flCol) * (0.58 + 0.49 * wrap) + vec3(1.0, 0.98, 0.93) * rim * 0.19;
      }
#if ACTOR_KIND == 1
      else if (mId == 15) {
        // 진급 사령관 전용 약모 울 펠트 재질 (토리 딥포레스트 · 보리 플럼버건디 · 도리 더스크세룰리안)
        vec3 capCloth = (uQuaker == 1)
          ? vec3(0.18, 0.34, 0.30)
          : ((uQuaker == 2) ? vec3(0.38, 0.19, 0.27) : vec3(0.19, 0.31, 0.48));
        vec3 capRimTint = (uQuaker == 1)
          ? vec3(0.46, 0.72, 0.58)
          : ((uQuaker == 2) ? vec3(0.76, 0.48, 0.54) : vec3(0.50, 0.72, 0.94));
        vec3 felt = q - vec3(0.0, rig.hatBounce, 0.0);
        float feltGrain = clothNap(felt * vec3(42.0, 56.0, 32.0), camDist);
        coreCol = toLinear(capCloth) * (0.38 + 0.78 * wrap + 0.12 * feltGrain) + toLinear(capRimTint) * rim * 0.19;
      }
      else if (mId == 16) {
        // 진급 3종 개별 시그니처 휘장 재질 (토리 에메랄드 잎 · 보리 진홍 로제트 · 도리 하늘빛 스카프)
        float accRim = rim * 0.88;
        if (uQuaker == 1) {
          vec3 emDeep = toLinear(vec3(0.12, 0.48, 0.31));
          vec3 emLit = toLinear(vec3(0.24, 0.74, 0.48));
          coreCol = mix(emDeep, emLit, 0.35 + 0.65 * wrap) + toLinear(vec3(0.62, 0.94, 0.72)) * accRim * 0.26 + vec3(0.86, 0.96, 0.88) * spec * 0.11;
        } else if (uQuaker == 2) {
          vec3 rosDeep = toLinear(vec3(0.42, 0.10, 0.16));
          vec3 rosLit = toLinear(vec3(0.74, 0.20, 0.28));
          coreCol = mix(rosDeep, rosLit, 0.34 + 0.66 * wrap) + toLinear(vec3(0.95, 0.56, 0.60)) * accRim * 0.22;
        } else {
          vec3 skyCloth = vec3(0.28, 0.64, 0.95);
          // 스카프 끝자락 은은한 크림 스트라이프 장식
          float stripeBand = 1.0 - smoothstep(0.010, 0.025, abs(q.y + 0.595));
          skyCloth = mix(skyCloth, vec3(0.95, 0.97, 1.0), stripeBand * 0.82);
          float knit = clothNap(q * vec3(32.0, 62.0, 32.0), camDist);
          coreCol = toLinear(skyCloth) * (0.42 + 0.72 * wrap + 0.12 * knit) + toLinear(vec3(0.76, 0.92, 1.0)) * accRim * 0.24;
        }
      }
#endif
#if ACTOR_KIND != 2
      else if (mId == 17) {
        // 산타 모자 진홍 벨벳 고깔 (따뜻한 림 + 미세 펠트결)
        vec3 felt = q - vec3(0.0, rig.hatBounce, 0.0);
        float velvetGrain = clothNap(felt * vec3(52.0, 34.0, 52.0), camDist);
        vec3 redDeep = toLinear(vec3(0.46, 0.05, 0.08));
        vec3 redLit = toLinear(vec3(0.84, 0.12, 0.16));
        coreCol = mix(redDeep, redLit, 0.23 + 0.77 * wrap) * (1.0 + 0.14 * velvetGrain)
          + toLinear(vec3(0.98, 0.44, 0.38)) * rim * (0.14 + 0.11 * wrap);
      }
      else if (mId == 18) {
        // 산타 모자 푹신한 흰 털 테두리·방울 (주간 블룸 번짐 방지를 위해 선형 알베도 상한 절제)
        vec3 wool = q - vec3(0.0, rig.hatBounce, 0.0);
        float woolGrain = clothNap(wool * vec3(33.0, 41.0, 33.0), camDist);
        coreCol = mix(vec3(0.32, 0.34, 0.40), toLinear(vec3(0.94, 0.93, 0.91)), wrap) * (1.0 + 0.16 * woolGrain)
          + toLinear(vec3(0.98, 0.96, 0.93)) * rim * 0.12;
      }
#endif
      else coreCol = toLinear(uBaseCol) * (0.35 + 0.80 * wrap);
      if (mId != 10) {
        float skyUpAcc = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        if (nightAmt > 0.005) {
          coreCol *= mix(1.0, 0.52 + 0.14 * skyUpAcc, nightAmt);
          coreCol += vec3(0.028, 0.046, 0.092) * (0.35 + 0.65 * skyUpAcc) * nightAmt;
        }
        if (warmAmt > 0.005) {
          float warmDotA = dot(N, Lw);
          float warmWrapA = pow(clamp(warmDotA * 0.62 + 0.38, 0.0, 1.0), 1.35);
          float warmRimA = rim * smoothstep(-0.22, 0.68, warmDotA);
          coreCol += coreCol * amberRimCol * warmWrapA * 0.34 * warmAmt;
          emissiveCol += amberRimCol * warmRimA * 0.22 * warmAmt;
        }
        if (snowAmt > 0.01 && (mId == 3 || mId == 8 || mId == 15 || mId == 17)) {
          // 모자 상단에도 눈 날씨 은은한 서리 기운을 살짝 얹어 솜결·주변 설경과 통일
          float hatFrost = smoothstep(0.35, 0.90, N.y) * snowAmt;
          vec3 hatFrostCol = mix(vec3(0.82, 0.89, 0.97), vec3(0.28, 0.41, 0.62), nightAmt);
          coreCol = mix(coreCol, hatFrostCol, hatFrost * (mId == 17 ? 0.14 : 0.18));
        }
      }
    }
    if (covered && (mId == 0 || mId == 11)) {
      float contact = smoothstep(-0.24, -0.035, q.y - brimY)
                    * (1.0 - smoothstep(0.14, 0.34, dot(q.xz, q.xz)));
      coreCol *= 1.0 - 0.22 * contact;
    }
    coreAlpha = 1.0;
  }

  vec3 furAccum = vec3(0.0);
  float furAlpha = 0.0;
#if ACTOR_KIND == 2
  float furLod = 1.0 - smoothstep(14.0, 20.0, camDist);
  float furLen = 0.042 * uFuzz * furLod;
#else
  float furLod = 1.0 - smoothstep(16.0, 22.0, camDist);
  float furLen = 0.082 * uFuzz * furLod;
#endif
  if (furLen > 0.004 && minPlushD < furLen && grazeMask > 0.02) {
    float jitter = hash12(gl_FragCoord.xy);
    float span = (hitMat >= 0.0) ? min(0.088, furLen * 1.22) : 0.22;
    float t0 = (hitMat >= 0.0) ? max(tStart, tHit - span) : max(tStart, minPlushT - span * 0.5);
    float t1 = (hitMat >= 0.0) ? tHit : min(tEnd, minPlushT + span * 0.5);
    float dtS = (t1 - t0) / 6.0;
    int furMax = 6 + min(uLoopZero, 0);
    for (int s = 0; s < 6; s++) {
      if (s >= furMax) break;
      float ts = t0 + (float(s) + jitter) * dtS;
      vec3 qs = toLocal(ro + rd * ts, rig);
      float dp = sdPlushOnly(qs, rig);
      if (dp > 0.0 && dp < furLen) {
        // 모자 챙 위쪽으로는 몸통 솜결이 새어 나오지 않도록 마스킹 (선물 모자 착용 일반 몽글이 포함)
#if ACTOR_KIND == 2
        float capMask = covered ? smoothstep(0.0, 0.16, brimY - qs.y) : 1.0;
        float strand = smoothstep(0.28, 0.86, noise3(qs * vec3(78.0, 58.0, 78.0)));
        float furOpacity = 0.30;
        float furBright = 0.94;
#else
        float capMask = covered ? smoothstep(0.0, 0.14, brimY - qs.y) : 1.0;
        float strand = smoothstep(0.24, 0.84, noise3(qs * vec3(62.0, 39.0, 62.0)));
        float furOpacity = 0.52;
        float furBright = 1.05;
#endif
        float tipLen = furLen * (0.25 + 0.75 * strand);
        float h = dp / max(tipLen, 0.001);
        if (h < 1.0 && capMask > 0.01) {
          float a = (1.0 - smoothstep(0.1, 1.0, h)) * furOpacity * grazeMask * capMask * (1.0 - furAlpha);
          vec3 bCol = toLinear(plushColorAt(qs, false)) * furBright;
          furAccum += bCol * a;
          furAlpha += a;
        }
      }
    }
    if (furAlpha > 0.002) {
      vec3 furN = (hitMat >= 0.0) ? N : normalize(ro + rd * minPlushT);
      float furSkyUp = clamp(furN.y * 0.5 + 0.5, 0.0, 1.0);
      // 역광에서도 아래쪽까지 균일하게 뜨지 않도록 한 번만 누적 솜결에 빛을 입힌다.
      float furLight = clamp(0.54 + 0.46 * dot(furN, L1), 0.0, 1.0);
      furAccum *= 0.68 + 0.46 * furLight;
      furAccum += vec3(0.072, 0.064, 0.052) * furAlpha * furLight;
      if (nightAmt > 0.005) {
        // 야간 솜털 테두리가 낮처럼 하얗게 뜨지 않도록 밤하늘 쿨 앰비언트로 조율
        furAccum *= mix(1.0, 0.46 + 0.14 * furSkyUp, nightAmt);
        furAccum += vec3(0.032, 0.056, 0.115) * (0.30 + 0.70 * furSkyUp) * nightAmt * furAlpha;
      }
      if (warmAmt > 0.005) {
        float furWarmDot = dot(furN, Lw);
        float furWarmWrap = pow(clamp(furWarmDot * 0.62 + 0.38, 0.0, 1.0), 1.35);
        furAccum += amberRimCol * (0.09 + 0.24 * furWarmWrap) * warmAmt * furAlpha;
      }
    }
  }

  float bodyA = furAlpha + coreAlpha * (1.0 - furAlpha);

  // 마우스 호버 시 발밑 링 대신 캐릭터 SDF 실루엣 외곽을 따라 은은하게 감싸는 아웃라인 (eco/auto/high · 낮/밤 공통)
  float hoverAmt = clamp(uHover, 0.0, 1.0);
  float outlineAlpha = 0.0;
  vec3 outlineColLin = vec3(0.0);
  if (hoverAmt > 0.004) {
    float hoverNight = smoothstep(0.0, 0.55, nightAmt);
    float hoverBreath = 0.95 + 0.05 * sin(tAnim * 2.4);
    // 밤·다크 배경에서는 대비가 커지므로 hoverNight에 맞춰 폭·휘도·알파를 보정해 낮과 동일한 은은함을 맞춘다.
    vec3 tintSrgb = mix(vec3(1.0, 0.97, 0.88), mix(uBaseCol, vec3(1.0), 0.55), mix(0.22, 0.30, hoverNight));
    // 야간 UnrealBloomPass 임계치(1.08~1.14) 미만으로 선형 휘도를 유지해 auto·eco 공통으로 블룸 과포화를 방지한다.
    outlineColLin = toLinear(tintSrgb) * mix(1.04, 0.62, hoverNight) * hoverBreath;
#ifdef ADMIRAL_CONSOLE_AURA
    // 대화창이 열려 있는 동안에도 흰 테두리 대신 후광과 같은 색으로 감싼다.
    outlineColLin = admiralStateAura(max(uAdmiralState, 0), 0) * 1.25 * hoverBreath;
#endif

    if (hitMat >= 0.0) {
      float hoverRim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), mix(2.8, 3.0, hoverNight));
      emissiveCol += outlineColLin * hoverRim * mix(0.26, 0.20, hoverNight) * hoverAmt;
    }

    float furOffset = 0.0;
#if ACTOR_KIND == 2
    if (abs(minOutlineMat - 11.0) < 0.5) {
      furOffset = furLen * mix(0.42, 0.28, hoverNight);
    }
#else
    if (minOutlineMat < 0.5 || abs(minOutlineMat - 7.0) < 0.5) {
      furOffset = furLen * mix(0.42, 0.28, hoverNight);
    }
#endif
    float outlineBand = clamp(
      camDist * mix(0.0092, 0.0068, hoverNight),
      mix(0.056, 0.042, hoverNight),
      mix(0.120, 0.082, hoverNight)
    );
    float effD = max(minOutlineD - furOffset, 0.0);
    if (effD < outlineBand) {
      float edge = 1.0 - smoothstep(0.0, outlineBand, effD);
      float softEdge = pow(edge, mix(1.45, 1.65, hoverNight));
      outlineAlpha = softEdge * mix(0.66, 0.44, hoverNight) * hoverAmt;
    }
  }

  bool usePlushDepth = false;
#if ACTOR_KIND == 2
  if (uAdmiralState >= 0) {
    float glow = clamp(rig.auraBoost, 0.0, 1.0);
    vec3 aura = uAdmiralState == 1 ? vec3(0.70, 0.91, 1.0)
              : uAdmiralState == 2 ? vec3(0.60, 1.0, 0.72)
              : uAdmiralState == 3 ? vec3(1.0, 0.68, 0.16) : vec3(1.0, 0.88, 0.40);
    // 별 본체 SDF(minPlushD) 기준으로 후광을 계산하고 바운딩 구 경계에서 부드럽게 감쇠한다.
    float effHaloD = max(0.0, minPlushD - furLen * 0.35);
    float edge = 1.0 - smoothstep(0.0, 0.16 + 0.13 * glow, effHaloD);
    float sphereEdgeFade = smoothstep(0.0, 0.32, disc / (sphereR * sphereR));
    float auraAlpha = pow(edge, 1.45) * (0.14 + 0.52 * glow) * sphereEdgeFade;
    // 이동 중 등 뒤로 흐르는 작은 잔광도 같은 볼륨 패스에서 합성한다.
    if (uTrail != 0 && uMoveSpeed > 0.01) {
      vec3 nearP = ro + rd * (-b);
      for (int i = 0; i < 3; i++) {
        float f = fract(tAnim * 1.3 + float(i) / 3.0);
        vec3 mote = vec3(sin(tAnim * 3.0 + float(i)) * 0.18, -0.14 + f * 0.38, -0.52 - f * 0.84);
        vec3 delta = nearP - mote;
        float radius = length(delta - rd * dot(delta, rd));
        float spark = (1.0 - smoothstep(0.02, 0.10, radius)) * sin(f * 3.14159);
        vec3 tint = uTrail == 2 ? vec3(1.0, 0.66, 0.80) : uTrail == 3
          ? 0.74 + 0.26 * cos(6.28318 * f + vec3(0.0, 2.1, 4.2)) : vec3(1.0, 0.92, 0.62);
        aura = mix(aura, tint, spark);
        auraAlpha = max(auraAlpha, spark * sphereEdgeFade);
      }
    }
#ifdef ADMIRAL_CONSOLE_AURA
    // 콘솔 아바타의 후광과 같은 색·폭·세기. 잔광이 앞서는 자리에서는 잔광을 그대로 둔다.
    float consoleEdge = 1.0 - smoothstep(0.0, mix(0.15, 0.26, glow), effHaloD);
    float consoleAlpha = pow(consoleEdge, 1.85) * clamp(0.18 + rig.auraBoost * 0.62, 0.0, 0.88) * uAuraGain * sphereEdgeFade;
    if (auraAlpha <= pow(edge, 1.45) * (0.14 + 0.52 * glow) * sphereEdgeFade) {
      auraAlpha = consoleAlpha;
      aura = pow(admiralStateAura(uAdmiralState, 0) * 1.25, vec3(1.0 / 2.2));
    }
#endif
    if (auraAlpha > outlineAlpha) {
      outlineAlpha = auraAlpha;
      outlineColLin = toLinear(aura);
      usePlushDepth = true;
    }
  }
#endif
  float haloA = outlineAlpha * (1.0 - bodyA);
  float baseA = bodyA + haloA;

  // 눈 날씨(uSnowWeather > 0) 입가 앞 은은한 하얀 입김 (추가 드로우콜 0 · 근접~중거리에서 주기적 피어오름)
  float breathAlpha = 0.0;
  float breathT = tEnd;
  if (snowAmt > 0.02 && camDist < 22.0 && uWorldAnim != 16 && uWorldAnim != 17 && uWorldAnim != 21) {
    float bCyc = fract(tAnim * 0.30 + uPhase * 0.19);
    if (bCyc > 0.06 && bCyc < 0.70) {
      float uB = (bCyc - 0.06) / 0.64;
      float envB = smoothstep(0.0, 0.20, uB) * (1.0 - smoothstep(0.44, 1.0, uB));
      if (envB > 0.01) {
#if ACTOR_KIND == 1
        vec3 mouthQ = vec3(0.0, -0.09, 0.58);
#elif ACTOR_KIND == 2
        vec3 mouthQ = vec3(0.0, -0.07, 0.44);
#else
        vec3 mouthQ = vec3(0.0, -0.09, 0.49);
#endif
        float driftX = sin(tAnim * 2.1 + uPhase) * 0.042 * uB;
        vec3 qP1 = mouthQ + vec3(driftX, 0.04 + uB * 0.26, 0.11 + uB * 0.34);
        vec3 qP2 = mouthQ + vec3(-driftX * 0.65, 0.01 + uB * 0.15, 0.05 + uB * 0.19);
        vec3 c1 = qP1 * rig.scale;
        c1.xz = rot2(rig.yawAdd) * c1.xz;
        c1 += rig.offset;
        vec3 c2 = qP2 * rig.scale;
        c2.xz = rot2(rig.yawAdd) * c2.xz;
        c2 += rig.offset;

        float r1 = mix(0.058, 0.165, uB);
        float r2 = mix(0.046, 0.122, uB);
        float dens = 0.0;

        float tP1 = dot(c1 - ro, rd);
        if (tP1 > tStart && tP1 < tEnd && (hitMat < 0.0 || tP1 < tHit + 0.06)) {
          vec3 hit1 = ro + rd * tP1;
          float d1 = length(hit1 - c1) / r1;
          if (d1 < 1.35) {
            float wisp1 = 0.74 + 0.26 * noise3(hit1 * 8.5 - vec3(0.0, uB * 2.4, 0.0));
            dens += exp(-d1 * d1 * 2.35) * wisp1;
            breathT = min(breathT, tP1);
          }
        }
        float tP2 = dot(c2 - ro, rd);
        if (tP2 > tStart && tP2 < tEnd && (hitMat < 0.0 || tP2 < tHit + 0.06)) {
          vec3 hit2 = ro + rd * tP2;
          float d2 = length(hit2 - c2) / r2;
          if (d2 < 1.35) {
            float wisp2 = 0.74 + 0.26 * noise3(hit2 * 9.5 - vec3(0.0, uB * 2.0, 1.3));
            dens += exp(-d2 * d2 * 2.45) * wisp2 * 0.85;
            breathT = min(breathT, tP2);
          }
        }
        float lodFade = 1.0 - smoothstep(15.0, 22.0, camDist);
        breathAlpha = clamp(dens * envB * snowAmt * lodFade * mix(0.46, 0.42, nightAmt), 0.0, 0.48);
      }
    }
  }

  float outA = breathAlpha + baseA * (1.0 - breathAlpha);
  if (outA < 0.02) discard;

  vec3 bodyPre = (furAccum + coreCol * coreAlpha * (1.0 - furAlpha)) * uWorldTint
    + emissiveCol * coreAlpha * (1.0 - furAlpha);
  vec3 basePre = bodyPre + outlineColLin * haloA;
  vec3 breathColLin = mix(vec3(0.86, 0.92, 0.98), vec3(0.46, 0.60, 0.82), nightAmt);
  vec3 pre = breathColLin * breathAlpha + basePre * (1.0 - breathAlpha);
  vec3 outLin = pre / outA;

  float bodyDepthT = (hitMat >= 0.0) ? tHit : ((furAlpha > 0.01 || usePlushDepth) ? minPlushT : minOutlineT);
  float depthT = (baseA > 0.02) ? bodyDepthT : breathT;
  vec3 worldHit = localToWorldPos(ro + rd * depthT);
  vec4 clip = uViewProj * vec4(worldHit, 1.0);
  gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;

  fragColor = vec4(outLin, clamp(outA, 0.0, 1.0));
${ACTOR_OUTPUT_GLSL}
}
`;

export const CONTACT_AO_VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const CONTACT_AO_FRAGMENT = /* glsl */ `
uniform float uOpacity;
uniform float uSceneNight;
in vec2 vUv;
out vec4 fragColor;
void main() {
  float r = length(vUv * 2.0 - 1.0);
  if (r >= 1.0) discard;
  // 발밑 밀착 코어 + 몸체 외곽(r≈0.55..0.95)으로 자연스럽게 번지는 부드러운 반음영 (더 월드·컴패니언 공용)
  float core = exp(-r * r * 3.1) * 0.54;
  float halo = smoothstep(1.0, 0.14, r);
  float penumbra = halo * halo * 0.26;
  float a = clamp((core + penumbra) * uOpacity, 0.0, 0.72);
  if (a < 0.004) discard;
  // 선형 공간 기준 자연스러운 쿨-올리브/인디고 접지 음영 (sRGB 톤매핑 후에도 밝은 바닥 위에서 은은하게 안착)
  vec3 dayAo = vec3(0.006, 0.012, 0.014);
  vec3 nightAo = vec3(0.002, 0.004, 0.011);
  vec3 col = mix(dayAo, nightAo, clamp(uSceneNight, 0.0, 1.0));
  fragColor = vec4(col, a);
${ACTOR_OUTPUT_GLSL}
}
`;

export const BEACON_HALO_VERTEX = /* glsl */ `
out vec3 vNormalView;
out vec3 vViewPos;
void main() {
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;
  vNormalView = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPos;
}
`;

export const BEACON_HALO_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
in vec3 vNormalView;
in vec3 vViewPos;
out vec4 fragColor;
void main() {
  vec3 N = normalize(vNormalView);
  vec3 V = normalize(vViewPos);
  float ndv = clamp(abs(dot(N, V)), 0.0, 1.0);
  float glow = pow(ndv, 1.65) * smoothstep(0.0, 0.52, ndv);
  float alpha = glow * uOpacity;
  if (alpha < 0.004) discard;
  fragColor = vec4(uColor, clamp(alpha, 0.0, 1.0));
${ACTOR_OUTPUT_GLSL}
}
`;
