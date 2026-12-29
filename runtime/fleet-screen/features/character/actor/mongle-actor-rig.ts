import { propFit } from "../props/prop-outfit.js";
import { worldBasicProp, WORLD_PROP_SLOTS, type WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { PropAttachments } from "../../the-world/client/props/attachments.js";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  BackSide,
  BoxGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  GLSL3,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
} from "three";

import { ADMIRAL_HATS_SDF_GLSL } from "../look/hat-glsl.js";
import {
  MONGLE_ACTIVITY_CODE,
  MONGLE_BODY_GLSL,
  MONGLE_ROLE_CODE,
  MONGLE_SDF_MATH_GLSL,
  MONGLE_SHAPE_CODE,
  MONGLE_STATE_CODE,
  PLUSH_VIVID_TONES,
  QUAKER_MORPH_CODE,
  QUAKER_PASTEL_TONES,
} from "../look/mongle-glsl.js";
import type { MongleActivity, MongleRole, MongleShape, MongleState, QuakerMorph } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../the-world/client/engine/meadow-shaders.js";
import { ADMIRAL_STATE_AURA_GLSL } from "../look/admiral-glsl.js";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type { WorldAdmiralCape, WorldAdmiralHat, WorldAdmiralTrail } from "../../the-world/shared/world-types.js";
import {
  admiralWorkSlot,
  admiralWorkTime,
  createAdmiralWorkPose,
  resolveAdmiralWorkKind,
  sampleAdmiralWorkPose,
  type AdmiralWorkKind,
  type AdmiralWorkPose,
} from "../motion/admiral-work-motion.js";

/**
 * `mongle-3d-glsl.ts` (현행 2D 사이드바 아바타와 동일 SSOT) 기반 360° 3D 월드 볼류메트릭 캐릭터 메쉬.
 *
 * - 제독모(Admiral Cap) 상단 솜결 번짐 방지 마스킹 및 낮 시간대 알베도 클램핑 적용
 * - 발밑 3D 타깃 링(선택 시 황동빛 링 · `[E]` 근접 시 하늘빛 링) 및 다이아몬드 승인 비콘 포함
 */

const ACTOR_VERTEX = /* glsl */ `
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

/**
 * 액터 종류(`ACTOR_KIND`: 0=일반 몽글, 1=진급 퀘이커, 2=별빛 요정)별로 전처리기 분기하는 프래그먼트 셰이더.
 *
 * Windows ANGLE(Direct3D11/FXC)에서 헬퍼 인라인·루프 전개로 인한 링크 시간 폭발과 GPU 프로세스 행을 막기 위해
 * 균일(uniform) 기반 `AnimRig` 계산은 CPU로 옮기고, `mapScene` 호출은 단일 비전개 루프로 통합하며,
 * 미사용 외형·소품·털 분기는 `ACTOR_KIND` 전처리기로 컴파일 전에 제거한다.
 */
const ACTOR_FRAGMENT = /* glsl */ `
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
vec2 opU(vec2 a, vec2 b) { return a.x < b.x ? a : b; }
#endif

#if ACTOR_KIND == 1
float sdQuakerBody(vec3 p) {
  vec3 pq = p - vec3(0.0, 0.08, 0.0);
  float head = sdSphere(pq - vec3(0.0, -0.05, 0.0), 0.50);
  float chL  = sdSphere(pq - vec3(-0.22, -0.21, 0.13), 0.27);
  float chR  = sdSphere(pq - vec3( 0.22, -0.21, 0.13), 0.27);
  float bust = sdEllipsoid(pq - vec3(0.0, -0.54, -0.03), vec3(0.42, 0.32, 0.36));
  float d = smin(head, smin(chL, chR, 0.16), 0.18);
  d = smin(d, bust, 0.16);
  return d;
}
#endif

struct AnimRig {
  vec3 offset;
  vec3 scale;
  float roll;
  float yawAdd;
  float pitchAdd;
  vec2 eyeShift;
  float eyeBlink;
  float wingFlapL;
  float wingFlapR;
  float hatBounce;
  float supermanPose;
  float fightPose;
  float legStride;
  float auraBoost;
  float blushAdd;
  int exprMode;
};

AnimRig unpackAnimRig() {
  AnimRig r;
  r.offset = uRig0.xyz;
  r.roll = uRig0.w;
  r.scale = uRig1.xyz;
  r.yawAdd = uRig1.w;
  r.pitchAdd = uRig2.x;
  r.eyeShift = uRig2.yz;
  r.eyeBlink = uRig2.w;
  r.wingFlapL = uRig3.x;
  r.wingFlapR = uRig3.y;
  r.hatBounce = uRig3.z;
  r.supermanPose = uRig3.w;
  r.fightPose = uRig4.x;
  r.legStride = uRig4.y;
  r.auraBoost = uRig4.z;
  r.blushAdd = uRig4.w;
  r.exprMode = uRigExprMode;
  return r;
}

float sdHappyEyeArc(vec2 p) {
  vec2 q = vec2(abs(p.x), p.y);
  float xC = clamp(q.x, 0.0, 0.084);
  float yC = 0.040 - (xC * xC) * 6.8;
  return length(q - vec2(xC, yC)) - 0.022;
}

float sdSleepyEyeLine(vec2 p) {
  vec2 q = vec2(abs(p.x), p.y);
  float xC = clamp(q.x, 0.0, 0.084);
  float yC = -0.015 + (xC * xC) * 2.8;
  return length(q - vec2(xC, yC)) - 0.017;
}

vec3 toPoseDir(vec3 q, AnimRig rig) {
  q.xz = rot2(-rig.yawAdd) * q.xz;
  // roll을 pitch 이전에 적용해 수평 슈퍼맨 비행 중 360° 에일러론 배럴롤이 진행 축(+Z) 기준으로 회전하도록 정렬
  q.xy = rot2(-rig.roll) * q.xy;
  q.yz = rot2(rig.pitchAdd) * q.yz;
  return q;
}

vec3 toLocal(vec3 p, AnimRig rig) {
  return toPoseDir(p - rig.offset, rig) / rig.scale;
}

#if ACTOR_KIND == 2
float sdMarioStar(vec3 q, AnimRig rig) {
  // 각진 능선 없이 말랑·몽글몽글한 마시멜로 쿠션 5각 별 (호버 · 슈퍼맨 비행 · 화이팅 포즈 · 질주 발구름 부드러운 블렌딩)
  vec3 sp = q - vec3(0.0, 0.01, 0.0);
  float core = sdEllipsoid(sp, vec3(0.45, 0.43, 0.38));

  // 1) 위쪽 꼭짓점 (모자 없음일 땐 통통하게 톡, 들꽃 화관은 둥글게 안착해 관통 방지, 모자 착용 시 안쪽으로 수납)
  float topY = (uHat == 3) ? 0.55 : ((uHat == 4) ? 0.41 : 0.39);
  float topPt = sdRoundCone(sp, vec3(0.0, 0.08, 0.0), vec3(0.0, topY, 0.0), 0.255, 0.155);

  // 2~3) 좌우 별 팔 꼭짓점: 기본 5각 별 ↔ 화이팅 만세 ↔ 슈퍼맨 비행 포즈
  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  float fp = clamp(rig.fightPose, -0.35, 1.0);

  vec3 armLStart = mix(vec3(-0.14, 0.03, 0.0), vec3(-0.14, 0.02, -0.02), sm);
  vec3 armLBase = vec3(-0.56, 0.17, 0.0);
  vec2 alOff = armLBase.xy - armLStart.xy;
  alOff = rot2(rig.wingFlapL * 0.26) * alOff;
  vec3 armLTip = vec3(armLStart.xy + alOff, 0.0);
  if (fp > 0.001) {
    // 양 별 팔을 바깥쪽 V자로 경쾌하게 번쩍 들어 모자와 실루엣이 겹치지 않는 5각 별 화이팅 자세 유지
    armLTip = mix(armLTip, vec3(-0.48, 0.45, 0.12), fp);
  } else if (fp < -0.001) {
    armLTip = mix(armLTip, vec3(-0.52, -0.02, 0.06), -fp);
  }
  armLTip = mix(armLTip, vec3(-0.38, -0.08, -0.05), sm);
  if (uWorldAnim == 23) {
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
  float armL = sdRoundCone(sp, armLStart, armLTip, 0.245, 0.152);

  vec3 armRStart = mix(vec3(0.14, 0.03, 0.0), vec3(0.12, 0.14, 0.03), sm);
  vec3 armRBase = vec3(0.56, 0.17, 0.0);
  vec2 arOff = armRBase.xy - armRStart.xy;
  arOff = rot2(-rig.wingFlapR * 0.26) * arOff;
  vec3 armRTip = vec3(armRStart.xy + arOff, 0.0);
  if (fp > 0.001) {
    armRTip = mix(armRTip, vec3(0.48, 0.45, 0.12), fp);
  } else if (fp < -0.001) {
    armRTip = mix(armRTip, vec3(0.52, -0.02, 0.06), -fp);
  }
  // 슈퍼맨 시그니처: 오른 별 팔을 앞으로 쭉 뻗어 히어로 비행 실루엣 완성!
  armRTip = mix(armRTip, vec3(0.22, 0.66, 0.06), sm);
  if (uWorldAnim == 23) {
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
  float armR = sdRoundCone(sp, armRStart, armRTip, 0.245, 0.152);

  // 4~5) 하단 좌우 별 다리: 기본 5각 대칭 ↔ 질주 교차 발구름 ↔ 낚시 입질 버팀 ↔ 슈퍼맨 비행 다리
  vec3 legLTip = vec3(-0.35, -0.47, 0.0);
  vec3 legRTip = vec3( 0.35, -0.47, 0.0);
  if (abs(rig.legStride) > 0.001) {
    legLTip += vec3(0.0, max(0.0, rig.legStride) * 0.08, rig.legStride * 0.16);
    legRTip += vec3(0.0, max(0.0, -rig.legStride) * 0.08, -rig.legStride * 0.16);
  }
  if (uWorldAnim == 27) {
    legLTip += vec3(-0.08, 0.03, 0.12);
    legRTip += vec3( 0.08, 0.03, 0.12);
  }
  legLTip = mix(legLTip, vec3(-0.19, -0.58, -0.04), sm);
  legRTip = mix(legRTip, vec3( 0.19, -0.58, -0.04), sm);
  float legL = sdRoundCone(sp, vec3(-0.08, -0.10, 0.0), legLTip, 0.245, 0.158);
  float legR = sdRoundCone(sp, vec3( 0.08, -0.10, 0.0), legRTip, 0.245, 0.158);

  float d = smin(core, topPt, 0.23);
  d = smin(d, armL, 0.23);
  d = smin(d, armR, 0.23);
  d = smin(d, legL, 0.22);
  d = smin(d, legR, 0.22);
  return d;
}
#endif

// 비행 중에도 자수가 천의 실제 폭과 밑단을 따르도록 거리장과 재질에 같은 재단선을 쓴다.
struct CapeDrape {
  float u;
  float speed;
  float billow;
  float hemY;
  float halfW;
};

CapeDrape capeDrape(float y, float sm) {
  float lenSpan = mix(0.48, 0.62, sm);
  float u = clamp((-0.09 - y) / lenSpan, 0.0, 1.0);
  float flightWind = (uWorldAnim == 21) ? 6.2
    : ((uWorldAnim == 17) ? 5.6
    : ((uWorldAnim == 16) ? mix(3.8, 6.4, sm)
    : ((uWorldAnim == 24) ? 3.2
    : ((uWorldAnim == 2) ? 2.6 : 0.0))));
  float spd = clamp(uMoveSpeed + flightWind, 0.0, 11.5);
  float billow = (0.11 + spd * 0.050 + max(0.0, -uJumpVel) * 0.048) * (u * u);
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
  float flutter = sin(t * (4.6 + spd * 1.50) - u * 5.6 + q.x * 4.0) * (0.018 + spd * 0.0075) * (u * u) + spiralWave;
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
// 눈 날씨 사령관 전용 산타 모자(mId == 17: 진홍 벨벳 고깔, mId == 18: 푹신한 흰 털 테두리·방울):
// 몸 원형(모양·색)·가슴/목 휘장·측면 별빛 참을 건드리지 않고 머리 위 기존 모자만 눈 날씨 동안 임시 교체한다.
vec2 mapSantaHat(vec2 res, vec3 hatOrigin, float hb, float sMin, float t, float pop) {
  float pScale = max(pop, 0.05);
  vec3 sp = (hatOrigin - vec3(0.0, hb, 0.0)) / pScale;
  sp.yz = rot2(-0.14 - hb * 0.58) * sp.yz;
  sp.xy = rot2(-0.08) * sp.xy;

  // 머리 곡면을 푹신하게 감싸는 흰 털 테두리 링 (mId == 18)
  float rEll = length(sp.xz / vec2(0.365, 0.345));
  float aTrim = atan(sp.z, rEll > 1e-5 ? sp.x : 1.0);
  float puff = (sin(aTrim * 8.0) * 0.008 + cos(aTrim * 5.0 + 1.1) * 0.006) * min(rEll, 1.0);
  // 안쪽은 얇은 흰 안감으로 닫아 고깔 밑면이 머리와 털 테두리 사이로 비치지 않게 한다.
  vec2 qTrim = vec2(max((rEll - 1.0) * 0.355, -0.060), sp.y - 0.015 - puff * 0.22);
  float trimRing = (length(qTrim) - (0.094 + puff * 0.62)) * 0.84;

  // 오른쪽 뒤로 부드럽게 꺾여 내려오는 진홍 벨벳 고깔 (mId == 17)
  float sway = sin(t * 2.4) * 0.016;
  vec3 peak = vec3(0.11 + sway * 0.4, 0.367, -0.04);
  vec3 tip = vec3(0.40 + sway, 0.23 - hb * 0.24, -0.10);
  float coneLower = sdRoundCone(sp, vec3(0.0, 0.04, 0.0), peak, 0.335, 0.174);
  float coneTail = sdRoundCone(sp, peak, tip, 0.152, 0.062);
  float cone = max(smin(coneLower, coneTail, 0.118), 0.015 - sp.y);

  // 고깔 끝에 달린 동그란 흰 털 방울 (mId == 18)
  vec3 pomPos = vec3(0.45 + sway * 1.25, 0.19 - hb * 0.30, -0.11);
  // 구면 여섯 방향으로 이어지는 솜방울. 경도에만 매달린 주름이 위아래 극점에서 뾰족하게 모이지 않게 한다.
  vec3 dp = sp - pomPos;
  vec3 dp2 = dp * dp;
  float r2 = dot(dp, dp);
  float puff6 = dot(dp2, dp2) / max(r2 * r2, 1e-6);
  float pom = sqrt(r2) - (0.101 + 0.012 * puff6);

  res = opU(res, vec2(cone * pScale * sMin, 17.0));
  res = opU(res, vec2(min(trimRing, pom) * pScale * sMin, 18.0));
  return res;
}
#endif

#if ACTOR_KIND == 1
// 진급 퀘이커 사령관 전용 약모(Garrison / Side Cap — uHat == 5):
// 제독의 넓은 흰 해군 제독모(uHat == 0)와 실루엣·색상 모두 뚜렷이 구분되는 날렵한 비스듬 약모 + 3종별 모자 포인트.
vec2 mapCommanderGarrisonCap(vec2 res, vec3 hatOrigin, float hb, float sMin) {
  vec3 gp = hatOrigin - vec3(0.0, 0.015 + hb, 0.0);
  gp.yz = rot2(-0.10 - hb * 0.55) * gp.yz;
  gp.xy = rot2(-0.18) * gp.xy;

  float zN = clamp(gp.z / 0.41, -1.0, 1.0);
  float capW = mix(0.245, 0.082, zN * zN);
  float archY = 0.075 + 0.036 * gp.z - 0.085 * gp.z * gp.z;
  float crease = 0.034 * exp(-gp.x * gp.x * 44.0) * smoothstep(-0.01, 0.11, gp.y);
  float capBody = sdEllipsoid(vec3(gp.x, gp.y - archY + crease, gp.z), vec3(max(capW, 0.072), 0.140, 0.415)) * 0.78;

  // 접힌 측면 커프(약모 특유의 곡선 띠)
  float cuffY = 0.014 + 0.022 * gp.z - 0.052 * gp.z * gp.z;
  float cuff = sdEllipsoid(vec3(gp.x, gp.y - cuffY, gp.z), vec3(capW + 0.034, 0.068, 0.422)) * 0.78;
  float capShell = smin(capBody, cuff, 0.026);
  res = opU(res, vec2(capShell * sMin, 15.0));

  // 접힌 커프 상단을 따라 앞·옆·뒤로 이어지는 은은한 샴페인 골드 파이핑
  vec2 pipeXZ = gp.xz / vec2(capW + 0.005, 0.411);
  float pipeR = (length(pipeXZ) - 1.0) * 0.21;
  float pipeH = gp.y - (cuffY + 0.038);
  float piping = length(vec2(pipeR, pipeH)) - 0.013;
  res = opU(res, vec2(piping * sMin, 4.0));

  if (uQuaker == 1) {
    // 토리: 약모 좌측 접힘선에 꽂은 에메랄드 쌍잎 장식 + 작은 금핀 (선물 모자 교체 시 함께 수납)
    vec3 lp1 = gp - vec3(-0.22, 0.075, 0.13);
    lp1.xy = rot2(0.56) * lp1.xy;
    lp1.yz = rot2(-0.32) * lp1.yz;
    vec3 lp2 = gp - vec3(-0.23, 0.045, 0.02);
    lp2.xy = rot2(0.82) * lp2.xy;
    lp2.yz = rot2(0.28) * lp2.yz;
    float leaves = min(
      sdEllipsoid(lp1, vec3(0.032, 0.115, 0.052)),
      sdEllipsoid(lp2, vec3(0.028, 0.095, 0.046))
    );
    float clasp = sdSphere(gp - vec3(-0.235, 0.028, 0.10), 0.024);
    res = opU(res, vec2(leaves * sMin, 16.0));
    res = opU(res, vec2(clasp * sMin, 4.0));
  } else if (uQuaker == 2) {
    // 보리: 약모 우측 전면 금빛 사령관 셰브론 + 후면 금빛 포인트 핀
    vec3 bp = gp - vec3(0.185, 0.055, 0.18);
    bp.xz = rot2(-0.46) * bp.xz;
    bp.x = abs(bp.x);
    float chevron = sdCapsule(bp, vec3(0.048, -0.022, 0.0), vec3(0.0, 0.024, 0.0), 0.012);
    float rearPin = sdSphere(gp - vec3(0.0, 0.055, -0.405), 0.028);
    res = opU(res, vec2(min(chevron, rearPin) * sMin, 4.0));
  } else {
    // 도리: 약모 좌측 전면 하늘빛 리본 윙 배지 + 작은 금핀
    vec3 dp = gp - vec3(-0.185, 0.055, 0.18);
    dp.xz = rot2(0.46) * dp.xz;
    float wing = sdEllipsoid(dp, vec3(0.072, 0.026, 0.020));
    float dotPin = sdSphere(dp - vec3(0.0, 0.0, 0.018), 0.020);
    res = opU(res, vec2(wing * sMin, 16.0));
    res = opU(res, vec2(dotPin * sMin, 4.0));
  }
  return res;
}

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
float thoughtBubbleScale(float cyc, float inA, float inB, float outA, float outB, float bounceAmp) {
  if (cyc < inA || cyc > outB) return 0.0;
  float popIn = smoothstep(inA, inB, cyc);
  float elastic = popIn + sin(popIn * 3.1415926) * bounceAmp * (1.0 - smoothstep(inB, inB + 0.09, cyc));
  float shrinkOut = 1.0 - smoothstep(outA, outB, cyc);
  return max(0.0, elastic * shrinkOut);
}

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
    vec3 sp = q - vec3(-0.47, 0.44 + charmBob + rig.hatBounce * 0.45, 0.18);
    sp.yz = rot2(0.06 + sin(t * 1.8) * 0.04) * sp.yz;
    sp.xz = rot2(-0.22 + cos(t * 1.6) * 0.05) * sp.xz;
    // 솜털 캐릭터와 어우러지는 은은한 소형 별빛 참 + 미세 위성 반짝임(mId 10은 호버 외곽선 번짐 제외)
    float charm = sdEllipsoid(sp, vec3(0.105, 0.105, 0.052));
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

vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0005)), vec3(2.2)); }
#ifdef ADMIRAL_CONSOLE_AURA
uniform float uAuraGain;
${ADMIRAL_STATE_AURA_GLSL}
#endif

vec3 plushColorAt(vec3 q, bool isWing) {
  vec3 col = uBaseCol;
#if ACTOR_KIND == 2
  float tipBright = smoothstep(0.30, 0.74, length(q.xy));
  col = mix(col, mix(col, vec3(1.0, 0.98, 0.78), 0.35), tipBright * 0.50);
#elif ACTOR_KIND == 1
  if (uQuaker == 1) col = isWing ? mix(uBaseCol, vec3(0.32, 0.52, 0.34), 0.28) : uBaseCol;
  else if (uQuaker == 2) col = isWing ? vec3(0.92, 0.89, 0.88) : vec3(0.95, 0.93, 0.92);
  else col = isWing ? mix(uBaseCol, vec3(0.32, 0.52, 0.72), 0.26) : uBaseCol;

  vec3 pq = q - vec3(0.0, 0.08, 0.0);
  float bibFace = 1.0 - smoothstep(0.26, 0.40, length((pq.xy - vec2(0.0, -0.23)) / vec2(0.90, 0.60)));
  float bibChest = 1.0 - smoothstep(0.25, 0.37, length((pq.xy - vec2(0.0, -0.55)) / vec2(0.84, 0.78)));
  float bibMask = max(bibFace, bibChest) * smoothstep(0.05, 0.26, pq.z);
  vec3 bibCol = (uQuaker == 2) ? vec3(0.99, 0.98, 0.97) : mix(col, vec3(0.96, 0.96, 0.94), 0.78);
  if (!isWing) col = mix(col, bibCol, bibMask);
#else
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
        float blushAmt = clamp(max(max(uBlush, rig.blushAdd), (expr == 1) ? 0.78 : 0.0), 0.0, 1.0);
        float eyeY = 0.04;
        vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift * 0.58;
        vec2 eL = ep - vec2(-0.132, 0.0);
        vec2 eR = ep - vec2( 0.132, 0.0);
        if (expr == 5) {
          float dWink = min(sdRoundedBox2(eL, vec2(0.044, 0.124), 0.042), sdHappyEyeArc(eR));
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
        float finalBlush = max(0.28, blushAmt * 0.68);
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
            length((pq.xy - vec2(-0.29, -0.18)) / vec2(0.105, 0.064)),
            length((pq.xy - vec2( 0.29, -0.18)) / vec2(0.105, 0.064))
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
          vec3 sp = q - vec3(-0.47, 0.44 + charmBob + rig.hatBounce * 0.45, 0.18);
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
        float outerTrimW = (uCape == 1) ? 0.092 : 0.076;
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
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export type WorldAnimMode =
  | "idle"
  | "walk"
  | "sprint"
  | "jump"
  | "sit"
  | "doze"
  | "sleep"
  | "talk"
  | "wave"
  | "cheer"
  | "spin"
  | "shake"
  | "work-edit"
  | "work-read"
  | "work-think"
  | "work-run"
  | "fly"
  | "dive"
  | "takeoff-charge"
  | "takeoff-ascend"
  | "hero-land"
  | "clap"
  | "twirl"
  | "fish-cast"
  | "fish-wait"
  | "fish-bite"
  | "tumble"
  | "barrel_roll"
  | "star_hop";

export type WorldExpression = "normal" | "happy" | "sleepy" | "surprised" | "focused";

export interface MongleActorRigParams {
  readonly baseId: number;
  readonly shape: MongleShape;
  readonly tone: IdentityTone;
  readonly quaker: QuakerMorph | null;
  /** true이면 주인공 전용 「⭐ 별빛 요정 몽글이 (Starlight Spirit)」 SDF 외형으로 렌더링한다. */
  readonly starlight?: boolean | undefined;
  readonly role: MongleRole;
  readonly scale: number;
  /** 제독의 후광을 콘솔 아바타와 같은 색과 세기로 그린다. 켜지 않으면 더 월드의 후광 그대로다. */
  readonly consoleAura?: boolean | undefined;
  readonly onPropsReady?: (() => void) | undefined;
}

export interface MongleActorRig {
  readonly propLabelHeight: number;
  readonly basicTrail: WorldAdmiralTrail;
  projectPropBounds: PropAttachments["projectBounds"];
  setOutfit(outfit: WorldOutfit | undefined): void;
  readonly group: Group;
  /** 제독 아바타 바디 톤 · 모자 · 망토를 실시간 변경한다. */
  setAdmiralStyle(tone: IdentityTone, hat: WorldAdmiralHat, cape?: WorldAdmiralCape): void;
  /** 제독 망토(`starlight` / `hero` / `forest` / `none`)를 실시간 변경한다. */
  setCape(cape: WorldAdmiralCape): void;
  /** 사령관/제독 선물 모자(`admiral` / `crown` / `explorer` / `none`, `null`이면 기본 외형 복원)를 실시간 적용한다. */
  setHat(hat: WorldAdmiralHat | null): void;
  /** 우천 시 초록 연잎 우산 전개 강도(`0..1`)를 실시간 설정한다. */
  setRainUmbrella(v: number): void;
  /** 야간 별빛 제독 자체 발광 황금 림 오라 강도(`0..1`)를 실시간 설정한다. */
  setNightGlow(v: number): void;
  updatePose(options: {
    readonly x: number;
    readonly groundY: number;
    readonly footX?: number;
    readonly footY?: number;
    readonly liftY: number;
    readonly z: number;
    readonly yaw: number;
    readonly state: MongleState;
    readonly activity: MongleActivity | null;
    readonly carrying: boolean;
    readonly needsAttention: boolean;
    readonly isSelected?: boolean | undefined;
    readonly isNearPlayer?: boolean | undefined;
    readonly isHovered?: boolean | undefined;
    readonly elapsed: number;
    readonly fuzz: number;
    readonly sunDir: Vector3;
    readonly worldTint: Vector3;
    readonly viewProj: import("three").Matrix4;
    readonly admiralStarState?: AdmiralStarState | undefined;
    readonly admiralTrail?: WorldAdmiralTrail | undefined;
    /** `consoleAura`일 때 밝은 바탕이면 콘솔 아바타처럼 후광을 옅게 한다. */
    readonly lightBackground?: boolean | undefined;
    /** 일하는 몸짓을 접고 숨만 쉰다. 사람이 제독을 끌고 있을 때 쓴다. */
    readonly admiralWorkHeld?: boolean | undefined;
    /** 일하는 몸짓의 시각(초). 앞으로의 모습을 미리 그릴 때만 넘기고, 넘기지 않으면 지금 시각을 쓴다. */
    readonly admiralWorkTimeSec?: number | undefined;
    readonly worldAnim?: WorldAnimMode | undefined;
    readonly expression?: WorldExpression | undefined;
    readonly animPhase?: number | undefined;
    readonly moveSpeed?: number | undefined;
    readonly jumpVel?: number | undefined;
    readonly landSquash?: number | undefined;
    readonly lookYaw?: number | undefined;
    readonly lookPitch?: number | undefined;
    readonly blush?: number | undefined;
    readonly hatBounce?: number | undefined;
    readonly flightRoll?: number | undefined;
    readonly flightPitch?: number | undefined;
    readonly rainUmbrella?: number | undefined;
    readonly snowWeather?: number | undefined;
    readonly nightGlow?: number | undefined;
    /** 현재 장면의 밤 가중치(`0` 낮 .. `1` 밤, 야간 쿨 앰비언트·접지 음영·호버 외곽선 보정용). */
    readonly sceneNight?: number | undefined;
    /** 가까운 등불·모닥불 방향의 월드 단위 벡터(호박빛 림·반사광용). */
    readonly warmLightDir?: Vector3 | undefined;
    /** 가까운 등불·모닥불 림 강도(`0..1`). */
    readonly warmLightStrength?: number | undefined;
    /** 2D 스테이징(컴패니언)용 접지 음영 디스크 X축 보정 기울기(rad, 기본 0=수평 지면). */
    readonly contactTilt?: number | undefined;
    /** 접지 음영 디스크의 `groundY` 기준 높이 오프셋(미지정 시 스케일 비례 기본값). */
    readonly contactOffsetY?: number | undefined;
    /** 발밑 땅의 기울기: +x, +z로 1m 갈 때 오르는 높이. 넘기지 않으면 접지 음영은 수평이다. */
    readonly groundSlopeX?: number | undefined;
    readonly groundSlopeZ?: number | undefined;
    /** 하던 몸짓과 강조를 걷고 선 자세로 돌아온 만큼(`0..1`). 넘기는 동안 넘기기 직전의 자세에서 이어진다. */
    readonly stand?: number | undefined;
  }): void;
  /** 외곽 아웃라인(호버·근접·선택) 페이드 전환이 아직 진행 중인지 반환한다(컴패니언 온디맨드 rAF 제어용). */
  isHoverTransitioning(): boolean;
  /** 제독이 일하는 몸짓을 하는 중인지 반환한다(컴패니언이 그리는 횟수를 정할 때 쓴다). */
  isWorkMotionActive(): boolean;
  dispose(): void;
}

interface SharedMongleRigResources {
  readonly cubeGeo: BoxGeometry;
  readonly shadowSphereGeo: SphereGeometry;
  readonly contactGeo: CircleGeometry;
  readonly crateGeo: BoxGeometry;
  readonly beaconGemGeo: OctahedronGeometry;
  readonly shadowMat: MeshBasicMaterial;
  readonly crateMat: MeshStandardMaterial;
  readonly beaconMat: MeshStandardMaterial;
}

let sharedRigResources: SharedMongleRigResources | null = null;
let sharedRigRefCount = 0;

function getSharedMongleRigResources(): SharedMongleRigResources {
  if (sharedRigResources) return sharedRigResources;
  const cubeGeo = new BoxGeometry(2, 2, 2);
  cubeGeo.computeBoundingSphere();
  const shadowSphereGeo = new SphereGeometry(0.55, 10, 8);
  const contactGeo = new CircleGeometry(1.12, 32);
  contactGeo.rotateX(-Math.PI * 0.5);
  const crateGeo = new BoxGeometry(0.38, 0.38, 0.38);
  // 부드럽게 세분화된 소형 별빛 물방울 젬(기존 각진 0.18 팔면체 대체)
  const beaconGemGeo = new OctahedronGeometry(0.095, 2);
  const shadowMat = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const crateMat = new MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xf59e0b, emissiveIntensity: 0.55, roughness: 0.35 });
  const beaconMat = new MeshStandardMaterial({
    color: 0xfff5d8,
    emissive: 0xfde68a,
    emissiveIntensity: 0.54,
    roughness: 0.34,
    metalness: 0.06,
    transparent: true,
    opacity: 0.92,
  });
  sharedRigResources = {
    cubeGeo,
    shadowSphereGeo,
    contactGeo,
    crateGeo,
    beaconGemGeo,
    shadowMat,
    crateMat,
    beaconMat,
  };
  return sharedRigResources;
}

/** 월드 런타임이 공용 액터 지오메트리·머티리얼 풀의 참조를 잡는다(중첩 마운트 보호). */
export function acquireSharedMongleRigResources(): SharedMongleRigResources {
  sharedRigRefCount += 1;
  return getSharedMongleRigResources();
}

/** 월드 런타임 종료 시 참조를 놓고, 마지막 참조(0)일 때만 dispose해 이전 WebGLRenderer 연결을 끊는다. */
export function releaseSharedMongleRigResources(): void {
  if (sharedRigRefCount > 0) sharedRigRefCount -= 1;
  if (sharedRigRefCount > 0) return;
  disposeSharedMongleRigResources();
}

/** 활성 참조가 없을 때 공용 액터 지오메트리·머티리얼을 dispose한다. */
export function disposeSharedMongleRigResources(): void {
  if (sharedRigRefCount > 0 || !sharedRigResources) return;
  const res = sharedRigResources;
  sharedRigResources = null;
  res.cubeGeo.dispose();
  res.shadowSphereGeo.dispose();
  res.contactGeo.dispose();
  res.crateGeo.dispose();
  res.beaconGemGeo.dispose();
  res.shadowMat.dispose();
  res.crateMat.dispose();
  res.beaconMat.dispose();
}

const CONTACT_UP = new Vector3(0, 1, 0);
const contactNormal = new Vector3();
const contactSlope = new Quaternion();

const CONTACT_AO_VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const CONTACT_AO_FRAGMENT = /* glsl */ `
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
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const BEACON_HALO_VERTEX = /* glsl */ `
out vec3 vNormalView;
out vec3 vViewPos;
void main() {
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewPos = -mvPos.xyz;
  vNormalView = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPos;
}
`;

const BEACON_HALO_FRAGMENT = /* glsl */ `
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
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

// 보조 머티리얼은 getSharedMongleRigResources() 가 월드 수명 동안 1회 지연 생성한다.

const ADMIRAL_HAT_CODE: Readonly<Record<string, number>> = {
  admiral: 0,
  crown: 1,
  explorer: 2,
  none: 3,
  flower_crown: 4,
};

/** 진급 퀘이커 기본 외형(선물 모자 미지정)에서 사용하는 사령관 전용 약모 코드. */
const QUAKER_DEFAULT_HAT_CODE = 5;

const ADMIRAL_CAPE_CODE: Readonly<Record<string, number>> = {
  starlight: 0,
  hero: 1,
  forest: 2,
  none: 3,
  aurora: 4,
};

const WORLD_ANIM_CODE: Readonly<Record<WorldAnimMode, number>> = {
  idle: 0,
  walk: 1,
  sprint: 2,
  jump: 3,
  sit: 4,
  doze: 5,
  sleep: 6,
  talk: 7,
  wave: 8,
  cheer: 9,
  spin: 10,
  shake: 11,
  "work-edit": 12,
  "work-read": 13,
  "work-think": 14,
  "work-run": 15,
  fly: 16,
  dive: 17,
  "takeoff-charge": 20,
  "takeoff-ascend": 21,
  "hero-land": 22,
  clap: 23,
  twirl: 24,
  "fish-cast": 25,
  "fish-wait": 26,
  "fish-bite": 27,
  tumble: 28,
  barrel_roll: 29,
  star_hop: 30,
};

const STAR_CODE: Record<AdmiralStarState, number> = { idle: 0, working: 1, complete: 2, attention: 3 };
const TRAIL_CODE: Record<WorldAdmiralTrail, number> = {
  none: 0, stardust: 1, sakura: 2, rainbow: 3,
};

const WORLD_EXPRESSION_CODE: Readonly<Record<WorldExpression, number>> = {
  normal: 0,
  happy: 1,
  sleepy: 2,
  surprised: 3,
  focused: 4,
};

function resolveStarlightRgb(tone: IdentityTone): readonly [number, number, number] {
  if (tone === "amber") {
    // 맑고 선명한 슈퍼마리오 스타 골드-옐로우
    return [1.0, 0.86, 0.22];
  }
  const rgb = PLUSH_VIVID_TONES[tone];
  return [
    rgb[0] * 0.82 + 0.18,
    rgb[1] * 0.82 + 0.18,
    rgb[2] * 0.82 + 0.18,
  ];
}

let rigReducedMotionBound = false;
let rigReducedMotion = false;

function isRigReducedMotion(): boolean {
  if (!rigReducedMotionBound && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    rigReducedMotionBound = true;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    rigReducedMotion = mq.matches;
    mq.addEventListener("change", (ev) => {
      rigReducedMotion = ev.matches;
    });
  }
  return rigReducedMotion;
}

function resolveRigTransitionDuration(prevAnim: number, nextAnim: number): number {
  if (isRigReducedMotion()) return 0;
  // 시네마틱 이륙·급강하·히어로 착지 시퀀스는 타이밍 정확도를 위해 즉시/초단기 전이
  if (
    (prevAnim === 20 && nextAnim === 21)
    || (prevAnim === 21 && nextAnim === 16)
    || nextAnim === 20
    || nextAnim === 17
    || nextAnim === 22
  ) {
    return 0.06;
  }
  // 낚시 캐스팅·입질 당기기 전이는 즉각적인 손맛을 위해 민첩하게(0.11초)
  if (nextAnim === 25 || nextAnim === 27) {
    return 0.11;
  }
  // 플레이어 지상 이동·질주·점프 전이는 민첩하게(0.16초)
  if (prevAnim <= 3 && nextAnim <= 3 && (prevAnim !== 0 || nextAnim !== 0)) {
    return 0.16;
  }
  // 작업 활동·상태·감정표현 전이는 부드럽게(0.34초)
  return 0.34;
}

interface ActorAnimRig {
  offX: number;
  offY: number;
  offZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  roll: number;
  yawAdd: number;
  pitchAdd: number;
  eyeX: number;
  eyeY: number;
  eyeBlink: number;
  wingFlapL: number;
  wingFlapR: number;
  wingFwdL: number;
  wingFwdR: number;
  hatBounce: number;
  supermanPose: number;
  fightPose: number;
  legStride: number;
  auraBoost: number;
  blushAdd: number;
  exprMode: number;
}

function createEmptyActorRig(): ActorAnimRig {
  return {
    offX: 0,
    offY: 0,
    offZ: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    roll: 0,
    yawAdd: 0,
    pitchAdd: 0,
    eyeX: 0,
    eyeY: 0,
    eyeBlink: 1,
    wingFlapL: 0,
    wingFlapR: 0,
    wingFwdL: 0,
    wingFwdR: 0,
    hatBounce: 0,
    supermanPose: 0,
    fightPose: 0,
    legStride: 0,
    auraBoost: 0,
    blushAdd: 0,
    exprMode: 0,
  };
}

/** 앞선 자세에서 선 자세로 잇는다. 한 바퀴 도는 몸짓은 되감지 않고 가까운 쪽으로 선다. */
function blendTowardStand(from: ActorAnimRig, rig: ActorAnimRig, k: number): void {
  for (const key of Object.keys(rig) as (keyof ActorAnimRig)[]) {
    if (key === "exprMode") {
      if (k < 0.5) rig.exprMode = from.exprMode;
      continue;
    }
    let start = from[key];
    if (key === "roll" || key === "yawAdd" || key === "pitchAdd") {
      start -= Math.round((start - rig[key]) / (Math.PI * 2)) * Math.PI * 2;
    }
    rig[key] = mixNum(start, rig[key], k);
  }
}

function clampNum(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function mixNum(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function fractNum(x: number): number {
  return x - Math.floor(x);
}

function smoothstepNum(edge0: number, edge1: number, x: number): number {
  const t = clampNum((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 일하는 몸짓을 `gain`만큼 얹는다. 0이면 원래 자세 그대로다. */
function applyAdmiralWorkPose(rig: ActorAnimRig, pose: AdmiralWorkPose, gain: number): void {
  rig.offX = mixNum(rig.offX, pose.offX, gain);
  rig.offY = mixNum(rig.offY, pose.offY, gain);
  rig.scaleX = mixNum(rig.scaleX, pose.scaleX, gain);
  rig.scaleY = mixNum(rig.scaleY, pose.scaleY, gain);
  rig.scaleZ = mixNum(rig.scaleZ, pose.scaleZ, gain);
  rig.roll = mixNum(rig.roll, pose.roll, gain);
  rig.yawAdd = mixNum(rig.yawAdd, pose.yawAdd, gain);
  rig.pitchAdd = mixNum(rig.pitchAdd, pose.pitchAdd, gain);
  rig.eyeX = mixNum(rig.eyeX, pose.eyeX, gain);
  rig.eyeY = mixNum(rig.eyeY, pose.eyeY, gain);
  rig.wingFlapL = mixNum(rig.wingFlapL, pose.wingFlapL, gain);
  rig.wingFlapR = mixNum(rig.wingFlapR, pose.wingFlapR, gain);
  rig.fightPose = mixNum(rig.fightPose, pose.fightPose, gain);
  rig.legStride = mixNum(rig.legStride, pose.legStride, gain);
  rig.hatBounce += pose.hatBounce * gain;
  if (gain > 0.5 && rig.exprMode === WORLD_EXPRESSION_CODE.focused) rig.exprMode = pose.exprMode;
}

interface ActorAnimInputs {
  readonly isStarlight: boolean;
  readonly isQuaker: boolean;
  readonly expression: number;
  readonly animPhase: number;
  readonly moveSpeed: number;
  readonly jumpVel: number;
  readonly hatBounce: number;
}

/** 별빛 요정의 보행을 유지하고 제독의 유한 트릭만 정규화된 위상으로 계산한다. */
function applyAdmiralRig(rig: ActorAnimRig, star: AdmiralStarState, mode: WorldAnimMode, phase: number): void {
  const u = clampNum(phase, 0, 1);
  const arc = Math.sin(Math.PI * u);
  const turn = smoothstepNum(0, 1, u) * Math.PI * 2;
  rig.auraBoost = 0.14;
  if (star === "working") {
    rig.auraBoost = 0.56;
    rig.wingFlapL += 0.24;
    rig.wingFlapR -= 0.14;
  } else if (star === "complete") {
    rig.fightPose = 0.82;
    rig.hatBounce += 0.035;
    rig.auraBoost = 0.72;
  } else if (star === "attention") {
    rig.roll -= 0.15;
    rig.eyeY = 0.03;
    rig.wingFlapL += 0.36;
    rig.wingFlapR += 0.36;
    rig.auraBoost = 0.88;
  } else if (mode === "wave") {
    const w = clampNum((u - 0.32) / 0.68, 0, 1);
    const sweep = Math.sin(Math.min(u / 0.32, 1) * Math.PI * 2);
    const raise = Math.sin(w * Math.PI);
    rig.yawAdd += sweep * 0.28;
    rig.eyeX = sweep * 0.058;
    rig.wingFlapR += (1.45 + Math.sin(w * 18) * 0.76) * raise;
    rig.roll -= raise * 0.15;
    rig.hatBounce += raise * 0.045;
    rig.auraBoost += raise * 0.36;
    if (raise > 0.36) rig.exprMode = 5;
  } else if (mode === "spin" || mode === "barrel_roll") {
    if (mode === "spin") {
      rig.yawAdd += turn;
      rig.wingFlapL += arc * 0.65;
      rig.wingFlapR += arc * 0.65;
    } else {
      rig.roll += turn;
      rig.pitchAdd += arc * 0.34;
      rig.supermanPose = 0.72 * arc;
      rig.offX += Math.sin(u * Math.PI * 2) * 0.085;
      if (u > 0.54 && u < 0.9) rig.exprMode = 5;
    }
    rig.offY += arc * 0.16;
    rig.scaleX -= arc * 0.08;
    rig.scaleY += arc * 0.12;
    rig.hatBounce += arc * 0.08;
    rig.auraBoost += arc * 0.56;
  } else if (mode === "tumble" || mode === "star_hop") {
    const air = clampNum((u - 0.16) / 0.68, 0, 1);
    const squash = Math.sin(Math.PI * Math.min(1, u / 0.16, (1 - u) / 0.16));
    let hop = Math.sin(air * Math.PI);
    if (mode === "tumble") {
      rig.pitchAdd += smoothstepNum(0, 1, air) * Math.PI * 2;
      rig.legStride = Math.sin(air * Math.PI * 2) * 0.45;
    } else {
      hop = air < 0.55 ? Math.sin(air / 0.55 * Math.PI) : Math.sin((air - 0.55) / 0.45 * Math.PI) * 0.72;
      rig.fightPose = Math.min(1, hop * 1.8) - squash * 0.24;
      rig.roll += Math.sin(air * Math.PI * 2) * 0.14;
    }
    rig.offY += hop * 0.23 - squash * 0.08;
    rig.scaleX += squash * 0.15 - hop * 0.08;
    rig.scaleY += hop * 0.12 - squash * 0.17;
    rig.scaleZ += squash * 0.12;
    rig.hatBounce += hop * 0.085 + squash * (u < 0.5 ? -0.025 : 0.055);
    rig.auraBoost += hop * 0.62;
    if (u < 0.16) rig.exprMode = 4;
  }
}

function computeActorAnimRigFor(
  out: ActorAnimRig,
  worldAnim: number,
  state: number,
  activity: number,
  t: number,
  inp: ActorAnimInputs,
): void {
  out.offX = 0;
  out.offY = 0;
  out.offZ = 0;
  out.scaleX = 1;
  out.scaleY = 1;
  out.scaleZ = 1;
  out.roll = 0;
  out.yawAdd = 0;
  out.pitchAdd = 0;
  out.eyeX = 0;
  out.eyeY = 0;
  out.eyeBlink = 1;
  out.wingFlapL = 0;
  out.wingFlapR = 0;
  out.wingFwdL = 0;
  out.wingFwdR = 0;
  out.hatBounce = clampNum(inp.hatBounce, -0.18, 0.18);
  out.supermanPose = 0;
  out.fightPose = 0;
  out.legStride = 0;
  out.auraBoost = 0;
  out.blushAdd = 0;
  out.exprMode = inp.expression;

  if (inp.isQuaker || inp.isStarlight) {
    const wAmp = (state === 1 || state === 2) ? 0.30 : 0.14;
    const wSpd = (state === 1 || state === 2) ? 7.0 : 3.2;
    const wf = Math.sin(t * wSpd) * wAmp;
    out.wingFlapL = wf;
    out.wingFlapR = wf;
  }

  const bt = fractNum(t / 4.4);
  if (bt > 0.92 && bt < 0.98) {
    out.eyeBlink = mixNum(1.0, 0.12, Math.sin(((bt - 0.92) / 0.06) * 3.14159));
  }

  if (worldAnim === 0) {
    if (state === 0) {
      const breath = Math.sin(t * 2.2);
      out.scaleX = 1.0 + breath * 0.025;
      out.scaleY = 1.0 - breath * 0.026;
      out.scaleZ = 1.0 + breath * 0.018;
      out.roll = Math.sin(t * 1.2) * 0.04;
    } else if (state === 1) {
      out.roll = Math.sin(t * 1.8) * 0.06;
      if (activity === 1) {
        const w = Math.sin(t * 2.2);
        out.roll = -0.12 + w * 0.05;
        out.eyeX = Math.sin(t * 1.5) * 0.04;
        out.eyeY = 0.04;
      } else if (activity === 2) {
        out.pitchAdd = 0.07;
        out.eyeX = Math.sin(t * 2.6) * 0.05;
        out.eyeY = -0.04;
      } else if (activity === 3) {
        const w = Math.sin(t * 7.8);
        out.scaleX = 1.0 + w * 0.06;
        out.scaleY = 1.0 - w * 0.07;
        out.scaleZ = 1.0 + w * 0.03;
        out.eyeX = -0.02;
        out.eyeY = -0.035;
      } else if (activity === 4) {
        const p = fractNum(t * 0.9);
        const sq = Math.sin(p * 6.28318);
        out.scaleX = 1.0 - sq * 0.08;
        out.scaleY = 1.0 + sq * 0.09;
        out.scaleZ = 1.0 - sq * 0.05;
      } else if (activity === 5) {
        const sc = Math.sin(t * 2.6);
        out.yawAdd = sc * 0.18;
        out.eyeX = sc * 0.05;
        out.eyeY = 0.025;
      } else if (activity === 6) {
        const w = Math.sin(t * 4.2);
        out.scaleX = 1.0 - w * 0.04;
        out.scaleY = 1.0 + w * 0.05;
      }
    } else if (state === 2 || state === 3) {
      const sw = Math.sin(t * 2.4);
      out.roll = sw * 0.16;
      out.eyeY = 0.035;
    }
  } else if (worldAnim === 1) {
    const spd = clampNum(inp.moveSpeed / 3.4, 0.40, 1.50);
    const g = t * (7.2 + spd * 3.6);
    const stepBounce = Math.abs(Math.sin(g));
    const st = (stepBounce - 0.5) * 0.075 * spd;
    out.roll = Math.sin(g) * (0.11 + 0.05 * spd);
    out.pitchAdd = 0.055 * spd;
    out.offY += stepBounce * 0.068 * spd;
    out.scaleX = 1.0 - st * 0.65;
    out.scaleY = 1.0 + st;
    out.scaleZ = 1.0 - st * 0.65;
    out.wingFlapL = Math.sin(g) * 0.34;
    out.wingFlapR = -Math.sin(g) * 0.34;
  } else if (worldAnim === 2) {
    const g = t * 15.2;
    const sb = Math.abs(Math.sin(g));
    const st = (sb - 0.45) * 0.13;
    out.pitchAdd = 0.26;
    out.roll = Math.sin(g) * 0.13;
    out.offY += sb * 0.095;
    out.scaleX = 1.0 - st * 0.70;
    out.scaleY = 1.0 + st;
    out.scaleZ = 1.0 + 0.05 - st * 0.45;
    out.wingFlapL = 0.18 + Math.sin(g * 1.15) * 0.42;
    out.wingFlapR = -0.18 - Math.sin(g * 1.15) * 0.42;
    out.legStride = Math.sin(g);
  } else if (worldAnim === 3) {
    const jv = clampNum(inp.jumpVel * 0.13, -0.22, 0.24);
    const stretch = Math.abs(jv);
    out.scaleX = 1.0 - stretch * 0.42;
    out.scaleY = 1.0 + stretch * 0.64;
    out.scaleZ = 1.0 - stretch * 0.42;
    out.pitchAdd = -jv * 0.42;
    out.wingFlapL = 0.44 + Math.sin(t * 14.0) * 0.16;
    out.wingFlapR = out.wingFlapL;
  } else if (worldAnim === 4) {
    const br = Math.sin(t * 1.8);
    out.offY = -0.10;
    out.scaleX = 1.10 + br * 0.022;
    out.scaleY = 0.87 - br * 0.020;
    out.scaleZ = 1.10 + br * 0.018;
    out.roll = Math.sin(t * 1.3) * 0.055;
    out.pitchAdd = -0.04;
    out.wingFlapL = -0.10;
    out.wingFlapR = -0.10;
  } else if (worldAnim === 5) {
    const ph = inp.animPhase > 0.001 ? inp.animPhase : t;
    const cyc = fractNum(ph / 3.6);
    const br = Math.sin(ph * 1.5);
    out.offY = -0.09;
    out.scaleX = 1.08 + br * 0.025;
    out.scaleY = 0.88 - br * 0.022;
    out.scaleZ = 1.08;
    if (cyc < 0.78) {
      const droop = smoothstepNum(0.05, 0.76, cyc);
      out.pitchAdd = droop * 0.30;
      out.roll = Math.sin(ph * 1.1) * 0.06 + droop * 0.08;
      if (droop > 0.28) out.exprMode = 2;
    } else if (cyc < 0.90) {
      const jolt = Math.sin(((cyc - 0.78) / 0.12) * 3.14159);
      out.pitchAdd = mixNum(0.28, -0.09, jolt);
      out.offY += jolt * 0.06;
      out.scaleX *= 1.0 - jolt * 0.06;
      out.scaleY *= 1.0 + jolt * 0.08;
      out.scaleZ *= 1.0 - jolt * 0.06;
      out.exprMode = 3;
    } else {
      const settle = (cyc - 0.90) / 0.10;
      out.pitchAdd = mixNum(-0.06, 0.02, settle);
    }
  } else if (worldAnim === 6) {
    const br = Math.sin(t * 1.25);
    out.offY = -0.12;
    out.roll = 0.23 + br * 0.025;
    out.pitchAdd = 0.10;
    out.scaleX = 1.11 + br * 0.045;
    out.scaleY = 0.84 - br * 0.038;
    out.scaleZ = 1.09 + br * 0.032;
    out.wingFlapL = -0.14;
    out.wingFlapR = -0.14;
    out.exprMode = 2;
  } else if (worldAnim === 7) {
    const nod = Math.sin(t * 6.8);
    out.pitchAdd = nod * 0.10;
    out.roll = Math.sin(t * 3.1) * 0.13;
    out.yawAdd = Math.sin(t * 2.4) * 0.10;
    out.offY += Math.max(0.0, nod) * 0.038;
    out.scaleX = 1.0 - nod * 0.03;
    out.scaleY = 1.0 + nod * 0.04;
    out.scaleZ = 1.0 - nod * 0.03;
    out.wingFlapL = Math.sin(t * 6.8) * 0.26;
    out.wingFlapR = -Math.sin(t * 6.8 + 0.6) * 0.26;
  } else if (worldAnim === 8) {
    const ph = inp.animPhase;
    const wv = Math.sin(ph * 11.5);
    const sq = Math.sin(ph * 5.8) * 0.05;
    out.roll = -0.14 + wv * 0.10;
    out.yawAdd = 0.08 + Math.sin(ph * 5.5) * 0.07;
    out.offY += Math.abs(Math.sin(ph * 5.8)) * 0.055;
    out.scaleX = 1.0 - sq;
    out.scaleY = 1.0 + sq;
    out.scaleZ = 1.0 - sq;
    out.wingFlapR = 0.54 + wv * 0.34;
    out.wingFlapL = -0.06 + Math.sin(ph * 4.0) * 0.06;
  } else if (worldAnim === 9) {
    const ph = inp.animPhase;
    if (ph < 0.18) {
      const dip = Math.sin((ph / 0.18) * 3.1415926);
      out.offY -= dip * 0.09;
      out.scaleX = 1.0 + dip * 0.14;
      out.scaleY = 1.0 - dip * 0.16;
      out.scaleZ = 1.0 + dip * 0.14;
      out.fightPose = -0.22 * dip;
    } else {
      const hp = ph - 0.18;
      const hop = Math.abs(Math.sin(hp * 7.6));
      const st = (hop - 0.32) * 0.16;
      out.offY += hop * 0.19;
      out.scaleX = 1.0 - st * 0.62;
      out.scaleY = 1.0 + st;
      out.scaleZ = 1.0 - st * 0.62;
      out.roll = Math.sin(hp * 7.6) * 0.14;
      out.wingFlapL = 0.50 + Math.sin(hp * 16.0) * 0.34;
      out.wingFlapR = out.wingFlapL;
      out.fightPose = 0.68 + hop * 0.32;
      out.blushAdd = 0.55;
      out.exprMode = 1;
    }
  } else if (worldAnim === 10) {
    const u = clampNum(inp.animPhase / 0.85, 0.0, 1.0);
    const easeU = u * u * (3.0 - 2.0 * u);
    const arc = Math.sin(u * 3.1415926);
    out.yawAdd = easeU * 6.2831853;
    out.offY += arc * 0.18;
    out.scaleX = 1.0 - arc * 0.12;
    out.scaleY = 1.0 + arc * 0.18;
    out.scaleZ = 1.0 - arc * 0.12;
    out.wingFlapL = arc * 0.56;
    out.wingFlapR = arc * 0.56;
  } else if (worldAnim === 11) {
    const ph = inp.animPhase;
    const env = Math.sin(clampNum(ph / 0.85, 0.0, 1.0) * 3.1415926);
    const sh = Math.sin(ph * 36.0) * env;
    out.roll = sh * 0.24;
    out.yawAdd = Math.cos(ph * 36.0) * env * 0.20;
    out.scaleX = 1.0 + Math.abs(sh) * 0.08;
    out.scaleY = 1.0 - Math.abs(sh) * 0.07;
    out.scaleZ = 1.0 + Math.abs(sh) * 0.06;
    out.wingFlapL = sh * 0.44;
    out.wingFlapR = -sh * 0.44;
    out.exprMode = 2;
  } else if (worldAnim === 12) {
    const w = Math.sin(t * 8.4);
    const hit = Math.pow(Math.max(0.0, w), 2.0);
    out.pitchAdd = 0.06 + hit * 0.16;
    out.scaleX = 1.0 + hit * 0.08;
    out.scaleY = 1.0 - hit * 0.09;
    out.scaleZ = 1.0 + hit * 0.05;
    out.eyeX = -0.02;
    out.eyeY = -0.04;
    out.wingFlapR = 0.18 + hit * 0.38;
  } else if (worldAnim === 13) {
    const sc = Math.sin(t * 2.8);
    out.pitchAdd = 0.12;
    out.yawAdd = sc * 0.12;
    out.eyeX = sc * 0.065;
    out.eyeY = -0.055;
  } else if (worldAnim === 14) {
    const w = Math.sin(t * 2.1);
    out.roll = -0.15 + w * 0.06;
    out.pitchAdd = -0.05;
    out.eyeX = Math.sin(t * 1.4) * 0.05;
    out.eyeY = 0.055;
  } else if (worldAnim === 15) {
    const p = Math.sin(t * 6.4);
    out.scaleX = 1.0 - p * 0.07;
    out.scaleY = 1.0 + p * 0.08;
    out.scaleZ = 1.0 - p * 0.05;
    out.offY += Math.max(0.0, p) * 0.045;
    out.wingFlapL = p * 0.25;
    out.wingFlapR = p * 0.25;
  } else if (worldAnim === 16) {
    const moveGlide = smoothstepNum(0.35, 4.8, inp.moveSpeed);
    const boost = smoothstepNum(20.0, 32.0, inp.moveSpeed);
    const hover = Math.sin(t * 2.9);
    out.offY += hover * mixNum(0.105, 0.038, moveGlide);
    if (inp.isStarlight) {
      // 정지 호버·저속 비행 중에도 뻣뻣히 서지 않고 은은하게 앞 기울임과 유영 포즈를 유지한다.
      const hoverSway = Math.sin(t * 2.1) * 0.045;
      out.pitchAdd = mixNum(0.38 + hoverSway, 0.80 + boost * 0.14, moveGlide);
      out.roll = Math.sin(t * 1.95) * mixNum(0.065, 0.030, moveGlide);
      out.scaleX = mixNum(0.99 + hover * 0.014, 0.94, moveGlide);
      out.scaleY = mixNum(1.02 - hover * 0.014, 1.09 + boost * 0.06, moveGlide);
      out.scaleZ = mixNum(0.99 + hover * 0.010, 0.95, moveGlide);
      const wf = mixNum(0.20 + Math.sin(t * 3.8) * 0.14, 0.09, moveGlide);
      out.wingFlapL = wf;
      out.wingFlapR = wf;
      out.supermanPose = mixNum(0.36, 1.0, moveGlide);
    } else if (inp.isQuaker) {
      const flapSpd = mixNum(9.2, 15.5 + boost * 3.5, moveGlide);
      const flap = Math.sin(t * flapSpd) * mixNum(0.34, 0.50, moveGlide);
      out.pitchAdd = mixNum(0.08, 0.62 + boost * 0.16, moveGlide);
      out.roll = Math.sin(t * 2.4) * mixNum(0.06, 0.035, moveGlide);
      out.scaleX = mixNum(1.0 + hover * 0.018, 0.96, moveGlide);
      out.scaleY = mixNum(1.0 - hover * 0.018, 1.06 + boost * 0.04, moveGlide);
      out.scaleZ = mixNum(1.0 + hover * 0.014, 0.96, moveGlide);
      out.wingFlapL = 0.24 + flap;
      out.wingFlapR = 0.24 + flap;
      out.supermanPose = moveGlide;
    } else {
      const paddle = Math.sin(t * mixNum(6.5, 12.0, moveGlide)) * 0.28;
      out.pitchAdd = mixNum(0.08, 0.68 + boost * 0.16, moveGlide);
      out.roll = Math.sin(t * 2.3) * mixNum(0.06, 0.03, moveGlide);
      out.scaleX = mixNum(1.0 + hover * 0.020, 0.95, moveGlide);
      out.scaleY = mixNum(1.0 - hover * 0.020, 1.06 + boost * 0.05, moveGlide);
      out.scaleZ = mixNum(1.0 + hover * 0.015, 0.96, moveGlide);
      out.wingFlapL = 0.22 + paddle;
      out.wingFlapR = 0.22 + paddle;
      out.supermanPose = moveGlide;
    }
    out.auraBoost = 0.34 + moveGlide * 0.26 + boost * 0.24;
    if (boost > 0.35 && out.exprMode === 0) out.exprMode = 1;
  } else if (worldAnim === 17) {
    const ph = inp.animPhase > 0.001 ? inp.animPhase : t;
    out.yawAdd = ph * 12.6;
    out.pitchAdd = inp.isStarlight ? 0.88 : 0.68;
    out.roll = Math.sin(ph * 9.0) * 0.10;
    out.scaleX = 0.88;
    out.scaleY = 1.18;
    out.scaleZ = 0.90;
    const dFlap = inp.isQuaker ? (0.52 + Math.sin(t * 18.0) * 0.24) : 0.58;
    out.wingFlapL = dFlap;
    out.wingFlapR = dFlap;
    out.supermanPose = 0.55;
    out.auraBoost = 1.0;
    out.exprMode = 1;
  } else if (worldAnim === 20) {
    const ph = clampNum(inp.animPhase, 0.0, 1.0);
    if (ph < 0.34) {
      const u = smoothstepNum(0.0, 0.34, ph);
      out.offY -= u * 0.11;
      out.scaleX = mixNum(1.0, 1.16, u);
      out.scaleY = mixNum(1.0, 0.82, u);
      out.scaleZ = mixNum(1.0, 1.16, u);
      out.pitchAdd = 0.14 * u;
      out.fightPose = -0.28 * u;
      out.auraBoost = u * 0.25;
      out.exprMode = 4;
    } else {
      const u = smoothstepNum(0.34, 0.62, ph);
      const hold = smoothstepNum(0.34, 1.0, ph);
      const pulse = Math.sin(ph * 26.0) * 0.022 * u;
      out.offY += mixNum(-0.11, 0.11, u) + pulse;
      out.scaleX = mixNum(1.16, 0.95, u);
      out.scaleY = mixNum(0.82, 1.15, u);
      out.scaleZ = mixNum(1.16, 0.95, u);
      out.pitchAdd = mixNum(0.14, -0.06, u);
      out.roll = Math.sin(ph * 18.0) * 0.045 * u;
      out.hatBounce += Math.sin(u * 3.1415926) * 0.07;
      out.wingFlapL = 0.65 * u;
      out.wingFlapR = 0.65 * u;
      out.fightPose = u;
      out.auraBoost = mixNum(0.28, 0.86, hold);
      out.blushAdd = 0.82 * u;
      out.exprMode = 1;
    }
  } else if (worldAnim === 21) {
    const ph = inp.animPhase > 0.001 ? clampNum(inp.animPhase, 0.0, 1.0) : fractNum(t * 1.4);
    const ease = smoothstepNum(0.0, 0.18, ph);
    out.yawAdd = ph * 15.707963;
    out.pitchAdd = -0.06 * ease;
    out.scaleX = mixNum(0.96, 0.86, ease);
    out.scaleY = mixNum(1.12, 1.24, ease);
    out.scaleZ = mixNum(0.96, 0.86, ease);
    out.wingFlapL = 0.72;
    out.wingFlapR = 0.72;
    out.fightPose = 0.88;
    out.auraBoost = 1.0;
    out.blushAdd = 0.65;
    out.exprMode = 1;
  } else if (worldAnim === 22) {
    const ph = clampNum(inp.animPhase, 0.0, 1.0);
    if (ph < 0.44) {
      const u = Math.sin((ph / 0.44) * 3.1415926);
      out.offY -= u * 0.16;
      out.scaleX = mixNum(1.0, 1.22, u);
      out.scaleY = mixNum(1.0, 0.72, u);
      out.scaleZ = mixNum(1.0, 1.22, u);
      out.pitchAdd = 0.22 * u;
      out.fightPose = -0.24 * u;
      out.auraBoost = (1.0 - ph / 0.44) * 0.65;
      out.exprMode = 4;
    } else {
      const u = smoothstepNum(0.44, 0.72, ph);
      const tail = 1.0 - smoothstepNum(0.85, 1.0, ph);
      const pop = Math.sin(u * 3.1415926);
      const kScale = pop * 0.75 * tail;
      out.offY += pop * 0.15 * tail;
      out.scaleX = mixNum(1.0, 0.94, kScale);
      out.scaleY = mixNum(1.0, 1.13, kScale);
      out.scaleZ = mixNum(1.0, 0.94, kScale);
      out.pitchAdd = -0.05 * u * tail;
      out.hatBounce += pop * 0.06 * tail;
      out.wingFlapL = 0.62 * u * tail;
      out.wingFlapR = 0.62 * u * tail;
      out.fightPose = u * tail;
      out.auraBoost = 0.32 * tail;
      out.blushAdd = 0.72 * tail;
      out.exprMode = 1;
    }
  } else if (worldAnim === 23) {
    const ph = inp.animPhase > 0.001 ? inp.animPhase : t;
    const clapWave = Math.sin(ph * 12.6);
    const clapHit = Math.pow(Math.max(0.0, clapWave), 2.0);
    const hop = Math.abs(Math.sin(ph * 6.3));
    out.offY += hop * 0.085;
    out.scaleX = 1.0 + clapHit * 0.055 - hop * 0.04;
    out.scaleY = 1.0 - clapHit * 0.055 + hop * 0.07;
    out.scaleZ = 1.0 + clapHit * 0.04;
    out.roll = Math.sin(ph * 6.3) * 0.11;
    out.pitchAdd = -0.04 + clapHit * 0.05;
    out.wingFlapL = 0.24 + clapWave * 0.36;
    out.wingFlapR = 0.24 + clapWave * 0.36;
    out.fightPose = 0.22 + clapHit * 0.24;
    out.blushAdd = 0.56;
    out.exprMode = 1;
  } else if (worldAnim === 24) {
    const u = inp.animPhase > 0.001 ? fractNum(inp.animPhase / 1.15) : fractNum(t * 0.85);
    const easeU = u * u * (3.0 - 2.0 * u);
    const arc = Math.sin(u * 3.1415926);
    out.yawAdd = easeU * 6.2831853;
    out.offY += arc * 0.16;
    out.roll = Math.sin(u * 6.2831853) * 0.10;
    out.scaleX = 1.0 - arc * 0.10;
    out.scaleY = 1.0 + arc * 0.14;
    out.scaleZ = 1.0 - arc * 0.10;
    out.wingFlapL = 0.42 + arc * 0.34;
    out.wingFlapR = 0.42 + arc * 0.34;
    out.fightPose = 0.45 + arc * 0.40;
    out.auraBoost = 0.32 + arc * 0.38;
    out.blushAdd = 0.65;
    out.exprMode = 1;
  } else if (worldAnim === 25) {
    const ph = clampNum(inp.animPhase, 0.0, 1.0);
    if (ph < 0.38) {
      const u = smoothstepNum(0.0, 0.38, ph);
      out.pitchAdd = -0.24 * u;
      out.yawAdd = -0.18 * u;
      out.roll = 0.06 * u;
      out.scaleX = mixNum(1.0, 0.96, u);
      out.scaleY = mixNum(1.0, 1.06, u);
      out.scaleZ = mixNum(1.0, 0.96, u);
      out.wingFlapR = 0.62 * u;
      out.exprMode = 4;
    } else if (ph < 0.68) {
      const u = smoothstepNum(0.38, 0.68, ph);
      out.pitchAdd = mixNum(-0.24, 0.26, u);
      out.yawAdd = mixNum(-0.18, 0.14, u);
      out.roll = mixNum(0.06, -0.07, u);
      out.offY += Math.sin(u * 3.1415926) * 0.055;
      out.scaleX = mixNum(0.96, 1.05, u);
      out.scaleY = mixNum(1.06, 0.94, u);
      out.scaleZ = mixNum(0.96, 1.05, u);
      out.wingFlapR = mixNum(0.62, -0.34, u);
      out.wingFlapL = -0.18 * u;
      out.exprMode = 4;
    } else {
      const u = smoothstepNum(0.68, 1.0, ph);
      out.pitchAdd = mixNum(0.26, 0.04, u);
      out.yawAdd = mixNum(0.14, 0.0, u);
      out.roll = mixNum(-0.07, 0.0, u);
      out.scaleX = mixNum(1.05, 1.0, u);
      out.scaleY = mixNum(0.94, 1.0, u);
      out.scaleZ = mixNum(1.05, 1.0, u);
      out.wingFlapR = mixNum(-0.34, 0.12, u);
      out.exprMode = 4;
    }
  } else if (worldAnim === 26) {
    const br = Math.sin(t * 2.1);
    const nod = Math.pow(Math.max(0.0, Math.sin(t * 0.65)), 6.0) * 0.065;
    out.offY += br * 0.014;
    out.scaleX = 1.0 + br * 0.012;
    out.scaleY = 1.0 - br * 0.014;
    out.scaleZ = 1.0 + br * 0.010;
    out.pitchAdd = 0.04 + nod;
    out.roll = Math.sin(t * 1.15) * 0.025;
    out.eyeX = Math.sin(t * 0.9) * 0.022;
    out.eyeY = -0.045;
    out.wingFlapR = 0.12 + Math.sin(t * 1.8) * 0.04;
    out.wingFlapL = -0.06;
  } else if (worldAnim === 27) {
    const pull = 0.5 + 0.5 * Math.sin(t * 17.5);
    out.offY -= 0.055 + pull * 0.032;
    out.pitchAdd = -0.26 - pull * 0.08;
    out.roll = Math.sin(t * 12.0) * 0.095;
    out.yawAdd = Math.cos(t * 11.0) * 0.055;
    out.scaleX = 1.06 + pull * 0.04;
    out.scaleY = 0.91 - pull * 0.03;
    out.scaleZ = 1.05;
    out.wingFlapL = -0.32 - pull * 0.20;
    out.wingFlapR = -0.36 - pull * 0.24;
    out.blushAdd = 0.45;
    out.exprMode = 3;
  }

  if (inp.isQuaker && isWorkingPose(worldAnim, state)) {
    applyQuakerWorkWings(out, activity, t);
  }
}

function isWorkingPose(worldAnim: number, state: number): boolean {
  return state === 1 && (worldAnim === 0 || (worldAnim >= 12 && worldAnim <= 15));
}

// 콘솔 아바타와 같은 날갯짓과 전방 회전. 월드 리그는 날개를 드는 각도의 부호가 반대다.
function applyQuakerWorkWings(out: ActorAnimRig, activity: number, t: number): void {
  switch (activity) {
    case MONGLE_ACTIVITY_CODE.think:
      out.wingFlapL = -0.16 - Math.abs(Math.sin(t * 4.5)) * 0.22;
      out.wingFlapR = 0.14 - Math.sin(t * 2.2) * 0.05;
      out.wingFwdL = 0.58;
      out.wingFwdR = -0.05;
      break;
    case MONGLE_ACTIVITY_CODE.read:
      out.wingFlapL = 0.12;
      out.wingFlapR = 0.10 - Math.max(0, Math.sin(t * 2.8)) * 0.26;
      out.wingFwdL = out.wingFwdR = 0.88;
      break;
    case MONGLE_ACTIVITY_CODE.edit:
      out.wingFlapL = 0.14;
      out.wingFlapR = 0.06 - Math.cos(t * 11) * 0.13;
      out.wingFwdL = 0.82;
      out.wingFwdR = 0.78 + Math.sin(t * 14) * 0.07;
      break;
    case MONGLE_ACTIVITY_CODE.run:
      out.wingFlapL = out.wingFlapR = -0.28 - Math.sin(t * 11) * 0.44;
      out.wingFwdL = out.wingFwdR = 0.14;
      break;
    case MONGLE_ACTIVITY_CODE.fetch:
      out.wingFlapL = 0.18;
      out.wingFlapR = -0.14 - Math.sin(t * 2.6) * 0.08;
      out.wingFwdL = -0.10;
      out.wingFwdR = 0.62;
      break;
    case MONGLE_ACTIVITY_CODE.delegate:
      out.wingFlapL = 0.22;
      out.wingFlapR = -0.56 - Math.sin(t * 7) * 0.26;
      out.wingFwdL = -0.08;
      out.wingFwdR = -0.10;
      break;
    case MONGLE_ACTIVITY_CODE.text: {
      const beat = Math.sin(t * 5.8);
      const left = Math.max(0, beat);
      const right = Math.max(0, -beat);
      out.wingFlapL = -0.05 - left * 0.42;
      out.wingFlapR = -0.05 - right * 0.42;
      out.wingFwdL = 0.38 + left * 0.20;
      out.wingFwdR = 0.38 + right * 0.20;
      break;
    }
    case MONGLE_ACTIVITY_CODE.compact: {
      const squeeze = 0.5 + 0.5 * Math.sin(t * 3.8);
      out.wingFlapL = out.wingFlapR = 0.08 - 0.34 * squeeze;
      out.wingFwdL = out.wingFwdR = 0.30 + 0.80 * squeeze;
      break;
    }
    case MONGLE_ACTIVITY_CODE.background:
      out.wingFlapL = out.wingFlapR = 0.16 - Math.sin(t * 2.2) * 0.06;
      out.wingFwdL = out.wingFwdR = 0.08;
      break;
  }
}

function hasWorldActivityProp(isQuaker: boolean, worldAnim: number, state: number, activity: number): boolean {
  if (isQuaker) {
    return isWorkingPose(worldAnim, state) && activity >= 1 && activity <= 7 && activity !== 4;
  }
  if (
    worldAnim === 8 || worldAnim === 9 || worldAnim === 10
    || worldAnim === 16 || worldAnim === 17
    || (worldAnim >= 20 && worldAnim <= 24)
  ) {
    return true;
  }
  return state === 1 && activity >= 1 && activity <= 6;
}

export function createMongleActorRig(params: MongleActorRigParams): MongleActorRig {
  const group = new Group();
  const isStarlight = params.starlight === true;
  const isQuaker = !isStarlight && Boolean(params.quaker);
  const body = isStarlight ? "admiral" : isQuaker ? "quaker" : params.shape;
  const actorKind = isStarlight ? 2 : isQuaker ? 1 : 0;
  const consoleAura = isStarlight && params.consoleAura === true;
  const phaseVal = params.baseId * 1.73;
  const boundRad = isStarlight ? 1.62 : 1.56;
  const initRgb = isStarlight
    ? resolveStarlightRgb(params.tone)
    : params.quaker
      ? QUAKER_PASTEL_TONES[params.quaker]
      : PLUSH_VIVID_TONES[params.tone];
  const initR = initRgb[0];
  const initG = initRgb[1];
  const initB = initRgb[2];

  const charCenter = new Vector3();
  const rig0 = new Vector4(0, 0, 0, 0);
  const rig1 = new Vector4(1, 1, 1, 0);
  const rig2 = new Vector4(0, 0, 0, 1);
  const rig3 = new Vector4(0, 0, 0, 0);
  const wingFwd = new Vector2();
  const rig4 = new Vector4(0, 0, 0, 0);
  const rigCurr = createEmptyActorRig();
  const rigPrev = createEmptyActorRig();
  const animInputsScratch: {
    isStarlight: boolean;
    isQuaker: boolean;
    expression: number;
    animPhase: number;
    moveSpeed: number;
    jumpVel: number;
    hatBounce: number;
  } = {
    isStarlight,
    isQuaker,
    expression: 0,
    animPhase: 0,
    moveSpeed: 0,
    jumpVel: 0,
    hatBounce: 0,
  };

  const mat = new ShaderMaterial({
    glslVersion: GLSL3,
    side: BackSide,
    transparent: true,
    depthWrite: true,
    defines: {
      ACTOR_KIND: actorKind,
      ...(consoleAura ? { ADMIRAL_CONSOLE_AURA: 1 } : {}),
    },
    uniforms: {
      uViewProj: { value: new Matrix4() },
      uCharCenter: { value: charCenter },
      uCharScale: { value: params.scale },
      uBoundRad: { value: boundRad },
      uCharYaw: { value: 0 },
      uTime: { value: 0 },
      uPhase: { value: phaseVal },
      uFuzz: { value: 1.05 },
      uBaseId: { value: params.baseId },
      uShape: { value: params.quaker ? 10 : MONGLE_SHAPE_CODE[params.shape] },
      uQuaker: { value: params.quaker ? QUAKER_MORPH_CODE[params.quaker] : 0 },
      uState: { value: 0 },
      uActivity: { value: 0 },
      uPrevState: { value: 0 },
      uPrevActivity: { value: 0 },
      uRole: { value: MONGLE_ROLE_CODE[params.role] },
      uHat: { value: isQuaker ? QUAKER_DEFAULT_HAT_CODE : 0 },
      uGiftHat: { value: -1 },
      uCape: { value: isStarlight ? 0 : 3 },
      // 제독 등판(-.396)을 기준으로 같은 망토를 체형별 등판에 맞춘다.
      uCapeOffset: { value: propFit[body][2] - propFit.admiral[2] },
      uAdmiralState: { value: -1 },
      uTrail: { value: 0 },
      uWorldAnim: { value: 0 },
      uPrevWorldAnim: { value: 0 },
      uAnimPhase: { value: 0 },
      uMoveSpeed: { value: 0 },
      uJumpVel: { value: 0 },
      uBlush: { value: 0 },
      uRainUmbrella: { value: 0 },
      uHeadClearance: { value: new Vector2() },
      uSnowWeather: { value: 0 },
      uNightGlow: { value: 0 },
      uSceneNight: { value: 0 },
      uHover: { value: 0 },
      uBaseCol: { value: new Vector3(initR, initG, initB) },
      uWorldLightDir: { value: new Vector3(0.5, 0.85, 0.4) },
      uWorldTint: { value: new Vector3(1, 1, 1) },
      uWarmLightDir: { value: new Vector3(0.5, 0.35, 0.7).normalize() },
      uWarmLightStrength: { value: 0 },
      uLoopZero: { value: 0 },
      ...(consoleAura ? { uAuraGain: { value: 0.66 } } : {}),
      uPropPasses: { value: 0 },
      uPropScaleIn: { value: 1.0 },
      uPropScaleOut: { value: 0.0 },
      uRig0: { value: rig0 },
      uRig1: { value: rig1 },
      uRig2: { value: rig2 },
      uRig3: { value: rig3 },
      uRig4: { value: rig4 },
      uWingFwd: { value: wingFwd },
      uRigExprMode: { value: 0 },
    },
    vertexShader: ACTOR_VERTEX,
    fragmentShader: ACTOR_FRAGMENT,
  });
  mat.customProgramCacheKey = () => `mongle-actor-${actorKind}${consoleAura ? "-console-aura" : ""}`;

  const shared = getSharedMongleRigResources();

  // 실제 바운딩 큐브 크기(boundRad * scale)와 일치시켜 카메라 프러스텀 컬링을 정확히 활성화한다.
  const volumeMesh = new Mesh(shared.cubeGeo, mat);
  volumeMesh.scale.setScalar(boundRad * params.scale);
  volumeMesh.frustumCulled = true;
  volumeMesh.renderOrder = 10;
  group.add(volumeMesh);

  // 보이지 않는 그림자 캐스터 코어
  const shadowCaster = new Mesh(shared.shadowSphereGeo, shared.shadowMat);
  shadowCaster.castShadow = true;
  shadowCaster.userData["isShadowCaster"] = true;
  shadowCaster.scale.setScalar(params.scale);
  group.add(shadowCaster);

  // 발밑 소프트 방사형 접지 접촉 음영 (Contact AO — 더 월드 지면·데스크톱 컴패니언 공용, 고도 연동 감쇠)
  const contactMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    uniforms: {
      uOpacity: { value: 0.78 },
      uSceneNight: { value: 0 },
    },
    vertexShader: CONTACT_AO_VERTEX,
    fragmentShader: CONTACT_AO_FRAGMENT,
  });
  const contactDisc = new Mesh(shared.contactGeo, contactMat);
  contactDisc.scale.setScalar(params.scale);
  contactDisc.renderOrder = 4;
  group.add(contactDisc);

  // 결과 운반용 3D 선물 상자 & 사령관 정체성 색을 머금은 은은한 별빛 물방울 비콘
  const crateMesh = new Mesh(shared.crateGeo, shared.crateMat);
  crateMesh.visible = false;
  group.add(crateMesh);

  const beaconRigMat = shared.beaconMat.clone();
  const beaconTintColor = new Color(initR, initG, initB);
  const beaconWarmCream = new Color(0xfff6dc);
  const beaconWarmGold = new Color(0xfde68a);
  beaconRigMat.color.copy(beaconWarmCream).lerp(beaconTintColor, 0.46);
  beaconRigMat.emissive.copy(beaconWarmGold).lerp(beaconTintColor, 0.40);
  const beaconMesh = new Mesh(shared.beaconGemGeo, beaconRigMat);
  beaconMesh.visible = false;
  beaconMesh.renderOrder = 11;
  group.add(beaconMesh);

  const beaconHaloColor = new Color(beaconWarmGold).lerp(beaconTintColor, 0.50);
  const beaconHaloMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new Vector3(beaconHaloColor.r, beaconHaloColor.g, beaconHaloColor.b) },
      uOpacity: { value: 0.30 },
    },
    vertexShader: BEACON_HALO_VERTEX,
    fragmentShader: BEACON_HALO_FRAGMENT,
  });
  const beaconHaloMesh = new Mesh(shared.beaconGemGeo, beaconHaloMat);
  beaconHaloMesh.visible = false;
  beaconHaloMesh.renderOrder = 10;
  group.add(beaconHaloMesh);

  let poseInitialized = false;
  let currWorldAnimCode = 0;
  let currStateCode = 0;
  let currActivityCode = 0;
  let prevWorldAnimCode = 0;
  let prevStateCode = 0;
  let prevActivityCode = 0;
  let animBlend = 1.0;
  let animBlendDur = 0.34;
  let lastPoseElapsed = -1;
  let hoverAlpha = 0.0;
  let hoverTarget = 0.0;
  /** 선 자세로 돌아오기 시작한 순간의 모습. `stand`를 넘기지 않는 곳에서는 늘 비어 있다. */
  let standFrom: { readonly rig: ActorAnimRig; readonly hover: number; readonly blush: number } | null = null;
  const workPose = createAdmiralWorkPose();
  let workGain = 0;
  let workGesture = 1;
  let workKind: AdmiralWorkKind | null = null;
  let workSlot: number | null = null;

  let baseHat = isQuaker ? QUAKER_DEFAULT_HAT_CODE : 0;
  let baseGiftHat = -1;
  let baseCape = isStarlight ? 0 : 3;
  let basicTrail: WorldAdmiralTrail = "none";
  let props: PropAttachments | undefined;
  let outfitVersion = 0;
  let propLabelHeight = 0;
  return {
    group,
    get propLabelHeight() { return propLabelHeight; },
    get basicTrail() { return basicTrail; },
    projectPropBounds(view, add) { props?.projectBounds(view, add); },
    setOutfit(outfit) {
      const version = ++outfitVersion;
      if (!isStarlight) {
        const hat = worldBasicProp(outfit?.head);
        const cape = worldBasicProp(outfit?.back);
        const trail = worldBasicProp(outfit?.trail);
        if (params.role === "commander") this.setHat(hat?.slot === "head" ? hat.value : null);
        this.setCape(cape?.slot === "back" ? cape.value : "none");
        basicTrail = trail?.slot === "trail" ? trail.value : "none";
      }
      if (!outfit || !WORLD_PROP_SLOTS.some(slot => outfit[slot] && !worldBasicProp(outfit[slot]))) {
        props?.dispose();
        props = undefined;
        return;
      }
      // 떡의 넓은 윗면은 둥근 챙이 묻히지 않도록 중앙 높이(.64) 위에 둔다.
      const crown = isStarlight || isQuaker ? .49 : params.shape === "tteok" ? .68
        : ([.62, .64, .63, .50, .68, .69, .55, .69, .69][MONGLE_SHAPE_CODE[params.shape]] ?? .61) - .03;
      void import("../../the-world/client/props/attachments.js").then(async ({ PropAttachments }) => {
        if (version !== outfitVersion) return;
        props ??= new PropAttachments(group, params.scale, crown, body);
        await props.set(outfit);
        if (version === outfitVersion) params.onPropsReady?.();
      }).catch(() => { /* 소품을 읽지 못해도 기본 외형은 남긴다. */ });
    },
    setAdmiralStyle(tone, hat, cape) {
      const baseCol = mat.uniforms["uBaseCol"]!.value as Vector3;
      if (isStarlight) {
        const [r, g, b] = resolveStarlightRgb(tone);
        baseCol.set(r, g, b);
      } else {
        const rgb = PLUSH_VIVID_TONES[tone];
        // 퀘이커 솜결의 포근한 파스텔 감을 살리면서 8색 톤을 또렷하게 반영
        baseCol.set(
          rgb[0] * 0.80 + 0.20,
          rgb[1] * 0.80 + 0.20,
          rgb[2] * 0.80 + 0.20,
        );
      }
      baseHat = ADMIRAL_HAT_CODE[hat] ?? 0;
      if (cape !== undefined) {
        baseCape = ADMIRAL_CAPE_CODE[cape] ?? 0;
      }
    },
    setCape(cape) {
      baseCape = ADMIRAL_CAPE_CODE[cape] ?? 0;
    },
    setHat(hat) {
      if (isStarlight) {
        baseHat = hat === null ? 0 : (ADMIRAL_HAT_CODE[hat] ?? 0);
        baseGiftHat = -1;
      } else if (params.quaker) {
        baseHat = hat === null
          ? QUAKER_DEFAULT_HAT_CODE
          : (ADMIRAL_HAT_CODE[hat] ?? QUAKER_DEFAULT_HAT_CODE);
        baseGiftHat = -1;
      } else {
        const code = hat === null ? -1 : (ADMIRAL_HAT_CODE[hat] ?? -1);
        baseGiftHat = code;
        if (code >= 0) {
          baseHat = code;
        }
      }
    },
    setRainUmbrella(v) {
      mat.uniforms["uRainUmbrella"]!.value = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    },
    setNightGlow(v) {
      mat.uniforms["uNightGlow"]!.value = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    },
    updatePose(opts) {
      const centerY = opts.groundY + opts.liftY + 0.62 * params.scale;
      charCenter.set(opts.x, centerY, opts.z);
      volumeMesh.position.copy(charCenter);
      shadowCaster.position.set(opts.x, centerY - 0.08 * params.scale, opts.z);
      const safeScale = Math.max(0.18, params.scale);
      const normLift = Math.max(0, opts.liftY) / safeScale;
      const showContact = normLift < 2.35;
      contactDisc.visible = showContact;
      if (showContact) {
        const groundLift = opts.contactOffsetY ?? Math.min(0.048, 0.046 * safeScale);
        const tilt = opts.contactTilt ?? 0;
        const backZ = tilt > 0.001 ? -0.04 * safeScale : 0;
        contactDisc.position.set(opts.x, opts.groundY + groundLift, opts.z + backZ);
        // 화면 보정(contactTilt)으로 먼저 돌리고, 그 결과를 땅 기울기에 맞춰 눕힌다.
        contactDisc.rotation.set(tilt, 0, 0);
        const slopeX = opts.groundSlopeX ?? 0;
        const slopeZ = opts.groundSlopeZ ?? 0;
        if (slopeX !== 0 || slopeZ !== 0) {
          contactNormal.set(-slopeX, 1, -slopeZ).normalize();
          contactDisc.quaternion.premultiply(contactSlope.setFromUnitVectors(CONTACT_UP, contactNormal));
        }
        const landBoost = (opts.landSquash ?? 0) * 0.14;
        const shrink = Math.max(0.42, 1 - normLift * 0.25 + landBoost);
        const heightFade = Math.max(0, Math.min(1, 1 - normLift / 2.25));
        const sceneNightVal = Math.max(0, Math.min(1, opts.sceneNight ?? 0));
        const nightSoften = 1 - sceneNightVal * 0.22;
        contactMat.uniforms["uOpacity"]!.value = (0.78 + landBoost * 0.28) * heightFade * heightFade * nightSoften;
        contactMat.uniforms["uSceneNight"]!.value = sceneNightVal;
        contactDisc.scale.set(params.scale * shrink, params.scale * shrink, params.scale * shrink);
      }

      // 근접(isNearPlayer)·마우스 호버(isHovered)·선택(isSelected) 모두 발밑 링 없이 은은한 외곽 아웃라인으로 강조한다.
      const isHighlighted = Boolean(opts.isHovered || opts.isNearPlayer || opts.isSelected);

      const nextStateCode = MONGLE_STATE_CODE[opts.state];
      // 세부 활동이 없는 작업 리듬은 이미 결정된 작업 자세와 같은 소품을 쓴다.
      let activity = opts.activity;
      if (opts.state === "running" && (!activity || activity === "run")) {
        if (opts.worldAnim === "work-think") activity = "think";
        else if (opts.worldAnim === "work-read") activity = "read";
        else if (opts.worldAnim === "work-edit") activity = "edit";
      }
      const nextActivityCode = activity ? MONGLE_ACTIVITY_CODE[activity] : 0;
      const star = isStarlight ? opts.admiralStarState : undefined;
      mat.uniforms["uAdmiralState"]!.value = star ? STAR_CODE[star] : -1;
      mat.uniforms["uTrail"]!.value = star && !props?.has("trail") ? TRAIL_CODE[opts.admiralTrail ?? "stardust"] : 0;
      // 제독의 spin/wave는 기존 월드 동작 위에 중첩하지 않고 기본 포즈에서 한 번만 합성한다.
      const baseAnim = star && (opts.worldAnim === "spin" || opts.worldAnim === "wave") ? "idle" : opts.worldAnim;
      const nextWorldAnimCode = baseAnim ? WORLD_ANIM_CODE[baseAnim] : 0;

      const isFirstPose = !poseInitialized;
      if (opts.stand === undefined) standFrom = null;
      else if (!standFrom && !isFirstPose) {
        // `rigCurr`에는 아직 앞서 그린 자세가 남아 있다.
        standFrom = { rig: { ...rigCurr }, hover: hoverAlpha, blush: mat.uniforms["uBlush"]!.value as number };
      }
      if (isFirstPose) {
        poseInitialized = true;
        currWorldAnimCode = nextWorldAnimCode;
        currStateCode = nextStateCode;
        currActivityCode = nextActivityCode;
        prevWorldAnimCode = nextWorldAnimCode;
        prevStateCode = nextStateCode;
        prevActivityCode = nextActivityCode;
        animBlend = 1.0;
      } else if (
        nextWorldAnimCode !== currWorldAnimCode
        || nextStateCode !== currStateCode
        || nextActivityCode !== currActivityCode
      ) {
        const dur = resolveRigTransitionDuration(currWorldAnimCode, nextWorldAnimCode);
        if (dur <= 0.001) {
          prevWorldAnimCode = nextWorldAnimCode;
          prevStateCode = nextStateCode;
          prevActivityCode = nextActivityCode;
          animBlend = 1.0;
        } else {
          prevWorldAnimCode = currWorldAnimCode;
          prevStateCode = currStateCode;
          prevActivityCode = currActivityCode;
          animBlend = 0.0;
          animBlendDur = dur;
        }
        currWorldAnimCode = nextWorldAnimCode;
        currStateCode = nextStateCode;
        currActivityCode = nextActivityCode;
      }

      const poseDt = lastPoseElapsed >= 0 ? Math.max(0, Math.min(0.1, opts.elapsed - lastPoseElapsed)) : 0;
      lastPoseElapsed = opts.elapsed;
      hoverTarget = isHighlighted ? 1.0 : 0.0;
      if (poseDt <= 0) {
        if (isFirstPose) hoverAlpha = hoverTarget;
      } else {
        const hoverRate = hoverTarget > hoverAlpha ? 13.0 : 10.0;
        hoverAlpha += (hoverTarget - hoverAlpha) * (1 - Math.exp(-hoverRate * poseDt));
        if (Math.abs(hoverTarget - hoverAlpha) < 0.004) {
          hoverAlpha = hoverTarget;
        }
      }
      if (opts.stand !== undefined) {
        hoverTarget = 0;
        hoverAlpha = (standFrom?.hover ?? 0) * (1 - opts.stand);
        // 아래에서 앞선 자세와 한 번에 섞는다. 걷기를 멈추는 블렌드가 겹치면 정한 때에 서지 못한다.
        animBlend = 1.0;
        prevWorldAnimCode = currWorldAnimCode;
        prevStateCode = currStateCode;
        prevActivityCode = currActivityCode;
      }
      mat.uniforms["uHover"]!.value = hoverAlpha;
      if (animBlend < 1.0) {
        animBlend = Math.min(1.0, animBlend + poseDt / Math.max(0.01, animBlendDur));
        if (animBlend >= 1.0) {
          prevWorldAnimCode = currWorldAnimCode;
          prevStateCode = currStateCode;
          prevActivityCode = currActivityCode;
        }
      }

      const exprCode = opts.expression ? WORLD_EXPRESSION_CODE[opts.expression] : 0;
      const animPhase = opts.animPhase ?? 0;
      const moveSpeed = opts.moveSpeed ?? 0;
      const jumpVel = opts.jumpVel ?? 0;
      const landSquash = opts.landSquash ?? 0;
      const lookYaw = opts.lookYaw ?? 0;
      const lookPitch = opts.lookPitch ?? 0;
      const hatBounce = opts.hatBounce ?? 0;
      const flightRoll = opts.flightRoll ?? 0;
      const flightPitch = opts.flightPitch ?? 0;
      const elapsed = star && isRigReducedMotion() ? 0 : opts.elapsed;
      const tAnim = elapsed + phaseVal;
      animInputsScratch.expression = exprCode;
      animInputsScratch.animPhase = animPhase;
      animInputsScratch.moveSpeed = moveSpeed;
      animInputsScratch.jumpVel = jumpVel;
      animInputsScratch.hatBounce = hatBounce;
      computeActorAnimRigFor(rigCurr, nextWorldAnimCode, nextStateCode, nextActivityCode, tAnim, animInputsScratch);
      const isBlending =
        animBlend < 0.999
        && (prevWorldAnimCode !== nextWorldAnimCode || prevStateCode !== nextStateCode || prevActivityCode !== nextActivityCode);
      if (isBlending) {
        computeActorAnimRigFor(rigPrev, prevWorldAnimCode, prevStateCode, prevActivityCode, tAnim, animInputsScratch);
        const k = smoothstepNum(0.0, 1.0, clampNum(animBlend, 0.0, 1.0));
        rigCurr.offX = mixNum(rigPrev.offX, rigCurr.offX, k);
        rigCurr.offY = mixNum(rigPrev.offY, rigCurr.offY, k);
        rigCurr.offZ = mixNum(rigPrev.offZ, rigCurr.offZ, k);
        rigCurr.scaleX = mixNum(rigPrev.scaleX, rigCurr.scaleX, k);
        rigCurr.scaleY = mixNum(rigPrev.scaleY, rigCurr.scaleY, k);
        rigCurr.scaleZ = mixNum(rigPrev.scaleZ, rigCurr.scaleZ, k);
        rigCurr.roll = mixNum(rigPrev.roll, rigCurr.roll, k);
        rigCurr.yawAdd = mixNum(rigPrev.yawAdd, rigCurr.yawAdd, k);
        rigCurr.pitchAdd = mixNum(rigPrev.pitchAdd, rigCurr.pitchAdd, k);
        rigCurr.eyeX = mixNum(rigPrev.eyeX, rigCurr.eyeX, k);
        rigCurr.eyeY = mixNum(rigPrev.eyeY, rigCurr.eyeY, k);
        rigCurr.eyeBlink = mixNum(rigPrev.eyeBlink, rigCurr.eyeBlink, k);
        rigCurr.wingFlapL = mixNum(rigPrev.wingFlapL, rigCurr.wingFlapL, k);
        rigCurr.wingFwdL = mixNum(rigPrev.wingFwdL, rigCurr.wingFwdL, k);
        rigCurr.wingFwdR = mixNum(rigPrev.wingFwdR, rigCurr.wingFwdR, k);
        rigCurr.wingFlapR = mixNum(rigPrev.wingFlapR, rigCurr.wingFlapR, k);
        rigCurr.hatBounce = mixNum(rigPrev.hatBounce, rigCurr.hatBounce, k);
        rigCurr.supermanPose = mixNum(rigPrev.supermanPose, rigCurr.supermanPose, k);
        rigCurr.fightPose = mixNum(rigPrev.fightPose, rigCurr.fightPose, k);
        rigCurr.legStride = mixNum(rigPrev.legStride, rigCurr.legStride, k);
        rigCurr.auraBoost = mixNum(rigPrev.auraBoost, rigCurr.auraBoost, k);
        rigCurr.blushAdd = mixNum(rigPrev.blushAdd, rigCurr.blushAdd, k);
        rigCurr.exprMode = k < 0.5 ? rigPrev.exprMode : rigCurr.exprMode;
      }

      if (star) {
        rigCurr.exprMode = exprCode;
        applyAdmiralRig(rigCurr, star, opts.worldAnim ?? "idle", animPhase);
      }

      // 서서 일할 때만 몸짓을 한다. 걷거나 조작을 시작하면 곧바로 접는다.
      const reduced = isRigReducedMotion();
      const workTimeSec = opts.admiralWorkTimeSec ?? admiralWorkTime();
      const workAnim = star === "working" && opts.worldAnim?.startsWith("work-") ? opts.worldAnim : null;
      if (workAnim && !reduced) {
        if (workGain === 0) workSlot = null;
        workGesture = clampNum(workGesture + (opts.admiralWorkHeld ? -poseDt / 0.12 : poseDt / 0.36), 0, 1);
        workGain = Math.min(1, workGain + poseDt / 0.36);
        const slot = admiralWorkSlot(workTimeSec);
        if (slot !== workSlot) {
          workSlot = slot;
          workKind = opts.activity === "delegate" ? "delegate"
            : workAnim === "work-run" ? null : resolveAdmiralWorkKind(workAnim);
        }
      } else {
        workGain = reduced ? 0 : Math.max(0, workGain - poseDt / 0.12);
      }
      if (star && workGain > 0) {
        applyAdmiralWorkPose(rigCurr, sampleAdmiralWorkPose(workPose, workKind, workTimeSec, workGesture), smoothstepNum(0, 1, workGain));
      }

      // 비행 뱅킹/배럴롤(±2π 전체 지원) · 피치 기울기 (player-controller 물리 연동)
      rigCurr.roll += flightRoll;
      if (nextWorldAnimCode === 16) {
        rigCurr.pitchAdd = clampNum(rigCurr.pitchAdd + flightPitch * 0.18, -0.45, 1.32);
      } else if (nextWorldAnimCode === 17) {
        rigCurr.pitchAdd = clampNum(rigCurr.pitchAdd + flightPitch * 0.22, -0.45, 1.32);
      } else if (nextWorldAnimCode !== 20 && nextWorldAnimCode !== 21 && nextWorldAnimCode !== 22) {
        rigCurr.pitchAdd += clampNum(flightPitch, -0.75, 0.85);
      }

      // 착지 스쿼시-앤-스트레치 (히어로 착지 자체 스쿼시와 이중 중첩 방지)
      const ls = nextWorldAnimCode === 22 ? 0.0 : clampNum(landSquash, 0.0, 1.0);
      if (ls > 0.001) {
        rigCurr.scaleX *= 1.0 + ls * 0.18;
        rigCurr.scaleY *= 1.0 - ls * 0.22;
        rigCurr.scaleZ *= 1.0 + ls * 0.18;
        rigCurr.offY -= ls * 0.09;
      }
      if (
        nextWorldAnimCode !== 3 && nextWorldAnimCode !== 16
        && nextWorldAnimCode !== 17 && nextWorldAnimCode !== 21
        && Math.abs(jumpVel) > 0.05
      ) {
        const jv = clampNum(jumpVel * 0.09, -0.16, 0.18);
        const absJv = Math.abs(jv);
        rigCurr.scaleX *= 1.0 - absJv * 0.34;
        rigCurr.scaleY *= 1.0 + absJv * 0.48;
        rigCurr.scaleZ *= 1.0 - absJv * 0.34;
      }

      // 부드러운 시선 추적 (눈동자 + 은은한 고개 회선 — 회오리·화이팅·스핀 중엔 고정 유지)
      const ly = clampNum(lookYaw, -1.0, 1.0);
      const lp = clampNum(lookPitch, -1.0, 1.0);
      rigCurr.eyeX += ly * 0.058;
      rigCurr.eyeY += lp * 0.048;
      if (
        nextWorldAnimCode !== 10 && nextWorldAnimCode !== 11 && nextWorldAnimCode !== 17
        && nextWorldAnimCode !== 20 && nextWorldAnimCode !== 21 && nextWorldAnimCode !== 22
        && nextWorldAnimCode !== 24 && nextWorldAnimCode !== 25 && nextWorldAnimCode !== 27
      ) {
        rigCurr.yawAdd += ly * 0.14;
        rigCurr.pitchAdd -= lp * 0.09;
      }

      let propPasses = 0;
      let propScaleIn = 1.0;
      let propScaleOut = 0.0;
      if (!isStarlight) {
        const hasCurrProp = hasWorldActivityProp(isQuaker, nextWorldAnimCode, nextStateCode, nextActivityCode);
        const hasPrevProp = hasWorldActivityProp(isQuaker, prevWorldAnimCode, prevStateCode, prevActivityCode);
        if (!isBlending) {
          if (hasCurrProp) propPasses = 1;
        } else if (hasCurrProp || hasPrevProp) {
          const tb = smoothstepNum(0.0, 1.0, clampNum(animBlend, 0.0, 1.0));
          propPasses = 2;
          propScaleIn = hasCurrProp ? smoothstepNum(0.25, 1.0, tb) : 0;
          propScaleOut = hasPrevProp ? 1.0 - smoothstepNum(0.0, 0.65, tb) : 0;
        }
      }

      let blush = opts.blush ?? 0;
      if (standFrom && opts.stand !== undefined && opts.stand < 1) {
        blendTowardStand(standFrom.rig, rigCurr, opts.stand);
        blush = mixNum(standFrom.blush, blush, opts.stand);
      }

      rig0.set(rigCurr.offX, rigCurr.offY, rigCurr.offZ, rigCurr.roll);
      rig1.set(rigCurr.scaleX, rigCurr.scaleY, rigCurr.scaleZ, rigCurr.yawAdd);
      rig2.set(rigCurr.pitchAdd, rigCurr.eyeX, rigCurr.eyeY, rigCurr.eyeBlink);
      rig3.set(rigCurr.wingFlapL, rigCurr.wingFlapR, rigCurr.hatBounce, rigCurr.supermanPose);
      wingFwd.set(rigCurr.wingFwdL, rigCurr.wingFwdR);
      rig4.set(rigCurr.fightPose, rigCurr.legStride, rigCurr.auraBoost, rigCurr.blushAdd);

      const umbrella = (opts.rainUmbrella ?? mat.uniforms["uRainUmbrella"]!.value) > .02
        && nextWorldAnimCode !== 16 && nextWorldAnimCode !== 17 && nextWorldAnimCode !== 21;
      props?.update(charCenter, opts.yaw, rig0, rig1, rig2.x, rig3.z, elapsed, opts.groundY, opts.liftY, umbrella, opts.footX, opts.footY, 0, reduced,
        Math.max(0, Math.min(1, opts.sceneNight ?? 0)));
      const top = props?.headTop ?? 0;
      const radius = props?.headRadius ?? 0;
      const clearance = top > 0 && umbrella ? top - .10 + Math.max(0, rig3.z) : 0;
      (mat.uniforms["uHeadClearance"]!.value as Vector2).set(clearance, radius > 0 ? radius + .09 : 0);
      // 키가 큰 모자 위로 우산을 올릴 때만 레이마칭 범위를 늘린다.
      const bound = clearance > 0 ? Math.max(boundRad, clearance + .82) : boundRad;
      mat.uniforms["uBoundRad"]!.value = bound;
      volumeMesh.scale.setScalar(bound * params.scale);
      const accessoryTop = umbrella ? (top ? Math.max(.74, clearance) + .62 : 0) : Math.max(top, props?.haloTop ?? 0);
      propLabelHeight = accessoryTop > 0 ? .62 + rig0.y + (accessoryTop + Math.max(0, rig3.z)) * rig1.y + .26 : 0;
      const head = props?.has("head");
      mat.uniforms["uHat"]!.value = head ? 6 : baseHat;
      mat.uniforms["uGiftHat"]!.value = head ? 6 : baseGiftHat;
      mat.uniforms["uCape"]!.value = props?.has("back") ? 3 : baseCape;
      mat.uniforms["uViewProj"]!.value = opts.viewProj;
      mat.uniforms["uCharYaw"]!.value = opts.yaw;
      mat.uniforms["uTime"]!.value = elapsed;
      mat.uniforms["uFuzz"]!.value = opts.fuzz;
      mat.uniforms["uState"]!.value = nextStateCode;
      mat.uniforms["uActivity"]!.value = nextActivityCode;
      mat.uniforms["uPrevState"]!.value = prevStateCode;
      mat.uniforms["uPrevActivity"]!.value = prevActivityCode;
      mat.uniforms["uWorldAnim"]!.value = nextWorldAnimCode;
      mat.uniforms["uPrevWorldAnim"]!.value = prevWorldAnimCode;
      mat.uniforms["uAnimPhase"]!.value = animPhase;
      mat.uniforms["uMoveSpeed"]!.value = moveSpeed;
      mat.uniforms["uJumpVel"]!.value = jumpVel;
      mat.uniforms["uBlush"]!.value = blush;
      mat.uniforms["uPropPasses"]!.value = propPasses;
      mat.uniforms["uPropScaleIn"]!.value = propScaleIn;
      mat.uniforms["uPropScaleOut"]!.value = propScaleOut;
      mat.uniforms["uRigExprMode"]!.value = rigCurr.exprMode;
      if (consoleAura) mat.uniforms["uAuraGain"]!.value = opts.lightBackground ? 0.46 : 0.66;
      if (opts.rainUmbrella !== undefined) {
        mat.uniforms["uRainUmbrella"]!.value = Math.max(0, Math.min(1, opts.rainUmbrella));
      }
      if (opts.snowWeather !== undefined) {
        mat.uniforms["uSnowWeather"]!.value = Math.max(0, Math.min(1, Number.isFinite(opts.snowWeather) ? opts.snowWeather : 0));
      }
      if (opts.nightGlow !== undefined) {
        mat.uniforms["uNightGlow"]!.value = Math.max(0, Math.min(1, opts.nightGlow));
      }
      if (opts.sceneNight !== undefined) {
        mat.uniforms["uSceneNight"]!.value = Math.max(0, Math.min(1, opts.sceneNight));
      }
      if (opts.warmLightDir !== undefined) {
        (mat.uniforms["uWarmLightDir"]!.value as Vector3).copy(opts.warmLightDir);
      }
      mat.uniforms["uWarmLightStrength"]!.value =
        opts.warmLightStrength !== undefined
          ? Math.max(0, Math.min(1, Number.isFinite(opts.warmLightStrength) ? opts.warmLightStrength : 0))
          : 0;
      (mat.uniforms["uWorldLightDir"]!.value as Vector3).copy(opts.sunDir);
      (mat.uniforms["uWorldTint"]!.value as Vector3).copy(opts.worldTint);

      crateMesh.visible = opts.carrying;
      if (opts.carrying) {
        crateMesh.position.set(opts.x, centerY + 0.85 * params.scale, opts.z);
        crateMesh.rotation.y = opts.elapsed * 2.5;
      }

      beaconMesh.visible = opts.needsAttention;
      beaconHaloMesh.visible = opts.needsAttention;
      if (opts.needsAttention) {
        const beaconPulse = 0.5 + 0.5 * Math.sin(opts.elapsed * 2.6 + phaseVal);
        const beaconY = centerY + 1.08 * params.scale + Math.sin(opts.elapsed * 2.8 + phaseVal) * 0.055 * params.scale;
        beaconMesh.position.set(opts.x, beaconY, opts.z);
        beaconMesh.rotation.y = opts.elapsed * 1.4;
        const bBreath = 0.94 + beaconPulse * 0.10;
        beaconMesh.scale.set(0.76 * bBreath * params.scale, 0.98 * bBreath * params.scale, 0.76 * bBreath * params.scale);
        beaconRigMat.emissiveIntensity = 0.46 + beaconPulse * 0.16;

        beaconHaloMesh.position.set(opts.x, beaconY, opts.z);
        beaconHaloMesh.rotation.y = -opts.elapsed * 0.8;
        const haloScale = (1.36 + beaconPulse * 0.14) * params.scale;
        beaconHaloMesh.scale.set(haloScale * 0.92, haloScale * 1.10, haloScale * 0.92);
        const nightBoost = opts.sceneNight ?? 0;
        beaconHaloMat.uniforms["uOpacity"]!.value = (0.24 + beaconPulse * 0.10) * (1.0 + nightBoost * 0.25);
      }
    },
    isHoverTransitioning() {
      return Math.abs(hoverTarget - hoverAlpha) >= 0.004;
    },
    isWorkMotionActive() {
      return workGain > 0;
    },
    dispose() {
      outfitVersion++;
      props?.dispose();
      mat.dispose();
      contactMat.dispose();
      beaconRigMat.dispose();
      beaconHaloMat.dispose();
    },
  };
}
