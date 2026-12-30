import type { AdmiralStarState, WorldAdmiralCape, WorldAdmiralHat } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

import {
  ADMIRAL_COAT_GLSL,
  ADMIRAL_POSE_GLSL,
  admiralStarGlsl,
  CAPE_DRAPE_GLSL,
  FACE_ARCS_GLSL,
  OP_UNION_GLSL,
  POSE_SPACE_GLSL,
  TO_LINEAR_GLSL,
} from "./body-glsl.js";
import { ADMIRAL_HATS_SDF_GLSL } from "./hat-glsl.js";
import { MONGLE_SDF_MATH_GLSL } from "./mongle-glsl.js";
import { PLUSH_VIVID_TONES, type MongleRgb } from "./mongle-palette.js";
import { ADMIRAL_CAPE_VALUES, ADMIRAL_FACE_VALUES, PROP_ZOOM } from "./surface-values.js";

const CAPE = ADMIRAL_CAPE_VALUES.portrait;
const FACE = ADMIRAL_FACE_VALUES.portrait;

/** 작은 제독 아바타의 셰이더와 제독의 색. 걸어 다니는 제독은 `actor-glsl.ts`가 그린다. */

export type AdmiralAvatarHat = WorldAdmiralHat;

export type AdmiralAvatarCape = WorldAdmiralCape;

export type AdmiralAttentionTone = "warn" | "coral";

export const ADMIRAL_STATE_CODE: Readonly<Record<AdmiralStarState, number>> = {
  idle: 0,
  working: 1,
  complete: 2,
  attention: 3,
};

export const ADMIRAL_YAW = -0.18;
export const ADMIRAL_PITCH = 0.08;

/**
 * 제독의 색을 정하는 톤 곡선. 컴패니언도 이 곡선으로 그린다.
 * three의 ACES는 색 채널을 섞어 레몬색 몸을 베이지로 바랜다. 이 곡선은 채널마다 따로 눌러 채도를 지킨다.
 */
export const ADMIRAL_TONE_CURVE_GLSL = `vec3 admiralToneCurve(vec3 c) {
  return clamp((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
}`;

/**
 * 더 월드 별빛 요정 기본 색조.
 * `amber`일 때 슈퍼마리오 스타 골드-옐로우(`[1.0, 0.86, 0.22]`),
 * 그 외 정체성 톤은 `PLUSH_VIVID_TONES`를 밝고 부드러운 별빛 톤으로 보정한다.
 */
export function resolveAdmiralStarRgb(tone: IdentityTone = "amber"): MongleRgb {
  if (tone === "amber") {
    return [1.0, 0.86, 0.22];
  }
  const rgb = PLUSH_VIVID_TONES[tone];
  return [
    rgb[0] * 0.82 + 0.18,
    rgb[1] * 0.82 + 0.18,
    rgb[2] * 0.82 + 0.18,
  ];
}

/** 상태별 후광 색(선형). 컴패니언도 이 색으로 그린다. `toLinear`가 먼저 있어야 한다. */
export const ADMIRAL_STATE_AURA_GLSL = `vec3 admiralStateAura(int state, int attentionTone) {
  if (state == 1) return toLinear(mix(vec3(1.0, 0.87, 0.34), vec3(0.30, 0.88, 0.98), 0.36));
  if (state == 2) return toLinear(mix(vec3(1.0, 0.90, 0.40), vec3(0.28, 0.92, 0.56), 0.38));
  if (state == 3) return toLinear(attentionTone == 1 ? vec3(0.99, 0.34, 0.36) : vec3(1.0, 0.70, 0.16));
  return toLinear(vec3(1.0, 0.88, 0.40));
}`;

export const ADMIRAL_VERT_SRC = `#version 300 es
precision highp float;

out vec2 vUv;

const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));

void main() {
  vec2 p = P[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const ADMIRAL_FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform float uTime;
uniform float uFuzz;
uniform float uYaw;
uniform float uPitch;
uniform int   uState;         // 0=idle, 1=working, 2=complete, 3=attention
uniform int   uAttentionTone; // 0=warn, 1=coral
uniform int   uHat;           // 0=admiral, 1=crown, 2=explorer, 3=none, 4=flower_crown
uniform int   uCape;          // 0=starlight, 1=hero, 2=forest, 3=none, 4=aurora
uniform int   uMini;          // 1=소형 아이콘(바닥 그림자 생략)
uniform int   uLightBg;       // 1=라이트 테마 배경 보정
uniform vec3  uBaseCol;
uniform vec2  uFragOffset;
uniform int   uLoopZero;      // 항상 0 — FXC 루프 강제 전개 방지 가드
uniform vec4  uRig0;          // offset.xyz, roll
uniform vec4  uRig1;          // scale.xyz, yawAdd
uniform vec4  uRig2;          // pitchAdd, eyeShift.xy, eyeBlink
uniform vec4  uRig3;          // wingFlapL, wingFlapR, hatBounce, supermanPose
uniform vec4  uRig4;          // fightPose, legStride, auraBoost, blushAdd
uniform int   uRigExprMode;   // 0=normal, 1=happy, 2=sleepy, 3=surprised, 4=focused, 5=wink

${MONGLE_SDF_MATH_GLSL}

${OP_UNION_GLSL}

${ADMIRAL_POSE_GLSL}

${FACE_ARCS_GLSL}

${POSE_SPACE_GLSL}

${admiralStarGlsl()}

float sdPlushOnly(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  return sdMarioStar(q, rig) * sMin;
}

${CAPE_DRAPE_GLSL}

CapeDrape capeDrape(float y, float sm, float auraBoost) {
  float lenSpan = mix(0.48, 0.62, sm);
  float u = clamp((-0.09 - y) / lenSpan, 0.0, 1.0);
  float spd = clamp((uState == 1 ? 1.8 : (uState == 2 ? 2.4 : (uState == 3 ? 2.1 : 0.6))) + sm * 4.8 + auraBoost * 1.4, 0.0, 8.5);
  float billow = (0.11 + spd * ${CAPE.billowPerSpeed}) * (u * u);
  float hemY = mix(-0.56, -0.68, sm) + billow * mix(0.22, 0.08, sm);
  float halfW = mix(0.23, mix(0.38, 0.42, sm), u);
  return CapeDrape(u, spd, billow, hemY, halfW);
}

// 등 뒤에서만 펄럭이는 4종 미니 망토
float sdStarlightCape(vec3 q, float t, AnimRig rig) {
  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  CapeDrape cape = capeDrape(q.y, sm, rig.auraBoost);
  float u = cape.u;
  float spd = cape.speed;
  float flutter = sin(t * (${CAPE.rate} + spd * ${CAPE.ratePerSpeed}) - u * ${CAPE.wave} + q.x * 4.0) * (${CAPE.sway} + spd * ${CAPE.swayPerSpeed}) * (u * u);
  float midY = 0.5 * (-0.09 + cape.hemY);
  float halfH = max(0.07, 0.5 * (-0.11 - cape.hemY));
  float curveZ = mix(-0.425, -0.465, sm) - mix(0.12, 0.18, sm) * u - cape.billow * mix(1.0, 0.72, sm) + flutter + mix(0.20, 0.10, sm) * q.x * q.x;
  vec3 cp = vec3(q.x, q.y - midY, q.z - curveZ);
  return sdRoundBox(cp, vec3(cape.halfW, halfH, 0.005), 0.032) * 0.65;
}

${ADMIRAL_HATS_SDF_GLSL}

vec3 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float starD = sdMarioStar(q, rig) * sMin;
  vec2 res = vec2(starD, 11.0);

  // 등 뒤에서 펄럭이는 4종 미니 망토 (uCape == 3이면 망토 없음)
  if (uCape != 3) {
    res = opU(res, vec2(sdStarlightCape(q, uTime, rig) * sMin, 9.0));
  }

  float hb = rig.hatBounce;
  if (uHat == 3) {
    vec3 mp = q - vec3(0.0, 0.68 + hb * 0.5, 0.0);
    vec3 m1 = vec3(cos(uTime * 2.2) * 0.29, sin(uTime * 3.1) * 0.052 + 0.03, sin(uTime * 2.2) * 0.29);
    vec3 m2 = vec3(cos(uTime * 2.2 + 3.14159) * 0.25, -sin(uTime * 2.7) * 0.042 - 0.02, sin(uTime * 2.2 + 3.14159) * 0.25);
    float motes = min(sdSphere(mp - m1, 0.033), sdSphere(mp - m2, 0.024));
    res = opU(res, vec2(motes * sMin, 10.0));
  } else if (uHat != 6) {
    float hatY = (uHat == 4) ? 0.46 : ((uHat == 1) ? 0.52 : 0.49);
    res = mapAdmiralHats(res, q - vec3(0.0, hatY, 0.0), hb, sMin, uHat);
  }
  return vec3(res, starD);
}

${TO_LINEAR_GLSL}
${ADMIRAL_TONE_CURVE_GLSL}

vec3 plushColorAt(vec3 q) {
  vec3 col = uBaseCol;
${ADMIRAL_COAT_GLSL}  return col;
}

${ADMIRAL_STATE_AURA_GLSL}

void main() {
  vec2 uv = (vUv - 0.5) * 2.0;
#ifdef ADMIRAL_PROP_DEPTH
  uv /= ${PROP_ZOOM};
#endif

  float camDist = 3.38;
  vec3 ro = vec3(0.0, 0.0, camDist);
  vec3 rd = normalize(vec3(uv * 0.96, -2.55));

  mat2 rP = rot2(uPitch);
  mat2 rY = rot2(uYaw);
  ro.yz = rP * ro.yz; rd.yz = rP * rd.yz;
  ro.xz = rY * ro.xz; rd.xz = rY * rd.xz;
  ro.y += 0.11;

  AnimRig rig = unpackAnimRig();
  vec3 auraColLin = admiralStateAura(uState, uAttentionTone);

  // 바닥 접지 음영 + 상태 후광 반사 (소형 20px 미니 아이콘에서는 생략해 실루엣 선명도 확보)
  vec3 floorCol = vec3(0.0);
  float floorAlpha = 0.0;
  if (rd.y < -0.001 && uMini == 0) {
    float tf = (-0.82 - ro.y) / rd.y;
    if (tf > 0.0 && tf < 10.0) {
      vec3 fp = ro + rd * tf;
      float lift = clamp(rig.offset.y, -0.1, 0.32);
      float shR = length((fp.xz - vec2(rig.offset.x, 0.0)) / vec2(0.66, 0.54));
      float sh = exp(-shR * shR * 2.7) * clamp(0.34 - lift * 0.72, 0.06, 0.40);
      vec3 shCol = (uLightBg == 1) ? vec3(0.18, 0.19, 0.24) : vec3(0.0, 0.0, 0.02);
      floorCol = shCol;
      floorAlpha = clamp(sh * (uLightBg == 1 ? 0.36 : 0.52), 0.0, 0.52);

      if (rig.auraBoost > 0.32) {
        vec2 gp = (fp.xz - vec2(rig.offset.x, 0.0)) / vec2(0.80, 0.46);
        float g = exp(-dot(gp, gp) * 2.3) * clamp((rig.auraBoost - 0.32) * 1.15, 0.0, 0.85);
        vec3 auraSrgb = pow(clamp(auraColLin, 0.0, 1.0), vec3(1.0 / 2.2));
        floorCol = mix(floorCol, auraSrgb, clamp(g * 0.95, 0.0, 1.0));
        floorAlpha = max(floorAlpha, clamp(g * (uLightBg == 1 ? 0.48 : 0.68), 0.0, 0.72));
      }
    }
  }

  vec3 oc = ro - vec3(0.0, 0.11, 0.0);
  float b = dot(oc, rd);
  float c = dot(oc, oc) - 1.62 * 1.62;
  float disc = b * b - c;
  if (disc < 0.0) {
#ifdef ADMIRAL_PROP_DEPTH
    gl_FragDepth = 1.0;
#endif
    fragColor = vec4(floorCol, floorAlpha);
    return;
  }
  float tStart = max(0.0, -b - sqrt(disc));
  float tEnd = -b + sqrt(disc);

  float t = tStart;
  float hitMat = -1.0;
  float tHit = tEnd;
  float minPlushD = 9.9;
  float minPlushT = tStart;
  vec3 hitP = vec3(0.0);
  vec3 N = vec3(0.0, 0.0, 1.0);
  float aoOcc = 0.0;
  float aoSca = 1.0;

  // 단일 mapScene 호출 루프: phase 0=레이마칭(최대 56), 1=사면체 노멀(4), 2=AO(4)
  int phase = 0;
  int stepIdx = 0;
  int maxIter = 64 + min(uLoopZero, 0);
  for (int iter = 0; iter < 64; iter++) {
    if (iter >= maxIter) break;
    vec3 evalP = vec3(0.0);
    vec3 tetE = vec3(0.0);
    float hAO = 0.0;
    if (phase == 0) {
      evalP = ro + rd * t;
    } else if (phase == 1) {
      tetE = 0.0024 * (2.0 * vec3(float(((stepIdx + 3) >> 1) & 1), float((stepIdx >> 1) & 1), float(stepIdx & 1)) - 1.0);
      evalP = hitP + tetE;
    } else if (phase == 2) {
      hAO = 0.035 + 0.075 * float(stepIdx);
      evalP = hitP + hAO * N;
    } else {
      break;
    }

    vec3 h = mapScene(evalP, rig);

    if (phase == 0) {
      if (h.z < minPlushD) {
        minPlushD = h.z;
        minPlushT = t;
      }
      bool doneRay = false;
      if (h.x < 0.0020) {
        hitMat = h.y;
        tHit = t;
        hitP = evalP;
        doneRay = true;
      } else {
        t += max(h.x * 0.88, 0.0065);
        stepIdx++;
        if (t > tEnd || stepIdx >= 56) doneRay = true;
      }
      if (doneRay) {
        stepIdx = 0;
        if (hitMat >= 0.0) {
          N = vec3(0.0);
          phase = 1;
        } else {
          phase = 3;
        }
      }
    } else if (phase == 1) {
      N += tetE * h.x;
      stepIdx++;
      if (stepIdx >= 4) {
        N = normalize(N);
        stepIdx = 0;
        phase = 2;
      }
    } else if (phase == 2) {
      aoOcc += (hAO - h.x) * aoSca;
      aoSca *= 0.68;
      stepIdx++;
      if (stepIdx >= 4) phase = 3;
    }
  }

  vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
  vec3 L2 = normalize(vec3( 0.72,-0.22, 0.52));
  vec3 L3 = normalize(vec3( 0.48, 0.70,-0.80));
  vec3 V = -rd;

  bool covered = uHat != 3;
  float brimY = 0.42 + rig.hatBounce;

  vec3 coreCol = vec3(0.0);
  float coreAlpha = 0.0;
  float grazeMask = 1.0;

  if (hitMat >= 0.0) {
    vec3 p = hitP;
    vec3 q = toLocal(p, rig);
    float ao = clamp(1.0 - 2.0 * aoOcc, 0.28, 1.0);
    int mId = int(hitMat + 0.5);

    if (mId == 11) {
      vec3 nLoc = normalize(toPoseDir(N, rig));
      vec3 starAlbedo = plushColorAt(q);

      // 슈퍼마리오 스타 시그니처 세로 타원 눈(| |) + 6종 표정(normal/happy/sleepy/surprised/focused/wink) + 복숭아 볼터치
      float eyeMask = 0.0;
      float eyeGlint = 0.0;
      if (q.z > 0.08 && nLoc.z > 0.16) {
        float frontFade = smoothstep(0.16, 0.36, nLoc.z);
        int expr = rig.exprMode;
        float blushAmt = clamp(max(rig.blushAdd, (expr == 1 || expr == 5) ? ${FACE.happyBlush} : 0.0), 0.0, 1.0);
        float eyeY = 0.04;
        vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift * 0.58;
        vec2 eL = ep - vec2(-0.132, 0.0);
        vec2 eR = ep - vec2( 0.132, 0.0);

        if (expr == 1) {
          // happy (^ ^ 반달 웃는 눈)
          float dArc = min(sdHappyEyeArc(eL), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dArc)) * frontFade;
        } else if (expr == 2) {
          // sleepy (- - 감은 눈)
          float dSlp = min(sdSleepyEyeLine(eL), sdSleepyEyeLine(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dSlp)) * frontFade;
        } else if (expr == 3) {
          // surprised / attention (◉ ◉ 크게 뜬 반짝 눈)
          float dEye = min(length(eL), length(eR)) - 0.096;
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float g1 = 1.0 - smoothstep(0.022, 0.036, length(nearE - vec2(-0.022, 0.032)));
          float g2 = 1.0 - smoothstep(0.011, 0.020, length(nearE - vec2(0.024, -0.024)));
          eyeGlint = clamp(g1 + g2 * 0.85, 0.0, 1.0) * eyeMask;
        } else if (expr == 4) {
          // focused (작업 집중 눈)
          float dEyeL = max(sdRoundedBox2(eL, vec2(0.046, 0.112), 0.044), eL.y - (0.042 - eL.x * 0.30));
          float dEyeR = max(sdRoundedBox2(eR, vec2(0.046, 0.112), 0.044), eR.y - (0.042 + eR.x * 0.30));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dEyeL, dEyeR))) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          eyeGlint = (1.0 - smoothstep(0.014, 0.024, length(nearE - vec2(-0.010, 0.012)))) * eyeMask;
        } else if (expr == 5) {
          // wink (왼눈 세로 타원 | · 오른눈 기쁜 반달 ^)
          float dL = sdRoundedBox2(eL, vec2(0.044, ${FACE.winkEye}), 0.042);
          float dR = sdHappyEyeArc(eR);
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dL, dR))) * frontFade;
          if (dL < dR) {
            eyeGlint = (1.0 - smoothstep(0.015, 0.027, length(eL - vec2(-0.009, 0.056)))) * eyeMask;
          }
        } else {
          // normal (세로 길쭉 검은 타원 눈 | | + 상단 하얀 하이라이트)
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

      grazeMask = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.55) * 0.62 * (1.0 - eyeMask);

      // 플러시 벨벳·솜결 볼류메트릭 셰이딩
      vec3 baseLin = toLinear(starAlbedo);
      float fAmt = 0.22 * clamp(uFuzz, 0.0, 1.5);
      vec3 fp = q * 34.0;
      float n0 = noise3(fp);
      vec3 fGrad = vec3(
        noise3(fp + vec3(0.18, 0.0, 0.0)) - n0,
        noise3(fp + vec3(0.0, 0.18, 0.0)) - n0,
        noise3(fp + vec3(0.0, 0.0, 0.18)) - n0
      );
      vec3 Nf = normalize(N + fGrad * (1.8 * fAmt) * (1.0 - eyeMask));
      float fineGrain = (noise3(q * 92.0) - 0.5) * (1.0 - eyeMask);

      float diff1 = clamp((dot(Nf, L1) + 0.40) / 1.40, 0.0, 1.0);
      float diff2 = clamp((dot(Nf, L2) + 0.30) / 1.30, 0.0, 1.0);
      float velvet = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.4);
      float rimBack = pow(clamp(dot(N, L3) * 0.5 + 0.5, 0.0, 1.0), 1.8) * velvet;

      vec3 deepPlush = pow(max(baseLin, vec3(0.002)), vec3(1.34)) * (uLightBg == 1 ? 0.22 : 0.18);
      vec3 warmShadow = mix(deepPlush, baseLin * vec3(0.56, 0.44, 0.34), 0.54);
      vec3 litCol = baseLin * 1.12 + vec3(0.024);

      coreCol = mix(warmShadow, litCol, pow(diff1, 1.02));
      coreCol += baseLin * diff2 * 0.15;
      float cushion = smoothstep(0.28, 0.68, length(q.xy));
      coreCol += mix(baseLin, vec3(1.0, 0.95, 0.80), 0.36) * (velvet * (0.24 + 0.22 * diff1) + rimBack * 0.34);
      coreCol += baseLin * vec3(0.15, 0.10, 0.06) * cushion * (1.0 - diff1);
      coreCol *= (1.0 + fineGrain * 0.10 * clamp(uFuzz, 0.0, 1.5));

      if (uLightBg == 1) {
        coreCol += vec3(0.025) * clamp(-N.y, 0.0, 1.0);
      }

      // 상태별 별빛 오라 림 글로우
      if (rig.auraBoost > 0.01) {
        float auraPulse = 0.90 + 0.10 * sin(uTime * 5.2);
        coreCol += auraColLin * (0.14 * rig.auraBoost + velvet * (0.72 * rig.auraBoost)) * auraPulse * (1.0 - eyeMask);
      }

      // 왕관 챙 아래 접촉 음영
      if (covered) {
        float contact = smoothstep(-0.24, -0.035, q.y - brimY)
                      * (1.0 - smoothstep(0.14, 0.34, dot(q.xz, q.xz)));
        coreCol *= 1.0 - 0.22 * contact;
      }

      coreCol *= mix(0.52, 1.0, ao);

      if (eyeMask > 0.001) {
        vec3 H1 = normalize(L1 + V);
        float eyeSpec = pow(max(dot(N, H1), 0.0), 28.0);
        vec3 eyeGloss = vec3(0.012, 0.011, 0.024) + vec3(0.32) * eyeSpec * 0.32;
        eyeGloss = mix(eyeGloss, vec3(1.12, 1.11, 1.08), eyeGlint);
        coreCol = mix(coreCol, eyeGloss, eyeMask);
      }
    } else {
      grazeMask = 0.0;
      vec3 H1 = normalize(L1 + V);
      float wrap = clamp((dot(N, L1) + 0.34) / 1.34, 0.0, 1.0);
      float edge = 1.0 - clamp(dot(N, V), 0.0, 1.0);
      float rim = edge * edge;
      float spec = pow(max(dot(N, H1), 0.0), 30.0);

      if (mId == 2) {
        // 해군 제독모 챙(바이저)
        coreCol = (toLinear(vec3(0.11, 0.13, 0.20)) * (0.35 + 0.90 * wrap)
          + vec3(0.06, 0.07, 0.10) * (spec * 0.65 + 0.46 * rim)) * ao;
      } else if (mId == 3) {
        // 흰 제독모 크라운 / 탐험가 깃털
        coreCol = (mix(vec3(0.26, 0.28, 0.34), toLinear(vec3(0.95, 0.94, 0.91)), wrap)
          + vec3(0.09, 0.085, 0.075) * rim) * ao;
      } else if (mId == 4) {
        // 금색 (황금 왕관 · 제독모 닻/금줄 · 탐험가 띠 · 들꽃 수술)
        vec3 darkGold = toLinear(vec3(0.42, 0.26, 0.08));
        vec3 brightGold = toLinear(vec3(0.98, 0.78, 0.28));
        float backRim = pow(max(dot(N, L3), 0.0), 2.8);
        coreCol = (mix(darkGold, brightGold, 0.26 + 0.78 * wrap)
          + vec3(1.0, 0.90, 0.58) * (spec * 0.78 + rim * 0.14)
          + brightGold * backRim * 0.36) * ao;
      } else if (mId == 5) {
        // 해군 제독모 남색 밴드
        coreCol = (toLinear(vec3(0.16, 0.20, 0.32)) * (0.35 + 0.82 * wrap)
          + vec3(0.04, 0.052, 0.09) * rim) * ao;
      } else if (mId == 6) {
        // 왕관 끝 진주·별빛 구슬
        vec3 orbCol = toLinear(vec3(1.0, 0.90, 0.42));
        coreCol = (orbCol * (0.46 + 0.72 * wrap)
          + vec3(1.0, 0.96, 0.82) * spec * 0.55
          + orbCol * rim * 0.28) * ao;
      } else if (mId == 8) {
        // 탐험가 챙모자 가죽 본체
        coreCol = (toLinear(vec3(0.54, 0.33, 0.17)) * (0.36 + 0.80 * wrap)
          + vec3(0.35, 0.22, 0.10) * (spec * 0.12 + rim * 0.18)) * ao;
      } else if (mId == 9) {
        // 4종 벨벳/오로라 미니 망토 (0=별빛 딥네이비 · 1=영웅 진홍 · 2=숲 에메랄드 · 4=오로라 별빛)
        vec3 nLocC = toPoseDir(N, rig);
        CapeDrape cape = capeDrape(q.y, clamp(rig.supermanPose, 0.0, 1.0), rig.auraBoost);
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
        vec3 auroraEmit = vec3(0.0);
        if (uCape == 4) {
          float rawWave = 0.5 + 0.5 * sin(q.y * 5.6 + q.x * 3.4 - uTime * 2.1 + sin(q.x * 5.8 + uTime * 1.4) * 0.85);
          float aurWave = smoothstep(0.14, 0.86, rawWave);
          float aurGold = smoothstep(0.56, 0.96, 0.5 + 0.5 * cos(q.y * 4.6 - q.x * 3.8 + uTime * 1.6));
          vec3 aurCyan = vec3(0.08, 0.92, 0.98);
          vec3 aurViolet = vec3(0.46, 0.22, 0.94);
          vec3 aurStar = vec3(1.0, 0.88, 0.34);
          baseCloth = mix(mix(aurCyan, aurViolet, aurWave), aurStar, aurGold * 0.58);
          rimTint = mix(aurCyan, aurStar, aurWave);
          auroraEmit = toLinear(baseCloth) * (0.18 + capeRim * 0.34);
        }
        float pleat = sin(capeV * 9.0 + sin(uTime * 2.0 - capeU * 2.8) * 0.32) * smoothstep(0.08, 0.55, capeU);
        float clothWrap = clamp(wrap + pleat * 0.08, 0.0, 1.0);
        vec3 capeVelvet = toLinear(baseCloth) * (0.34 + 0.74 * clothWrap)
          + toLinear(rimTint) * capeRim * (0.26 + 0.08 * clothWrap)
          + auroraEmit;
        float outerTrimW = (uCape == 1) ? ${CAPE.heroTrim} : ${CAPE.trim};
        float outerTrim = smoothstep(1.0 - outerTrimW - 0.016, 1.0 - outerTrimW + 0.016, capeU);
        float backFace = smoothstep(-0.12, 0.28, -nLocC.z) * smoothstep(0.14, 0.26, -q.z);
        vec2 stP = vec2(capeV * 0.31, (0.48 - capeU) * 0.44);
        float dBackStar = sdStar5_2D(stP, (uCape == 1) ? 0.118 : 0.106, (uCape == 2) ? 0.50 : 0.44);
        float backStarMask = (1.0 - smoothstep(-0.008, 0.008, dBackStar)) * backFace;
        vec3 goldTrimCol = toLinear(vec3(0.96, 0.78, 0.26)) * (0.54 + 0.56 * clothWrap)
          + vec3(0.95, 0.86, 0.52) * spec * 0.18;
        coreCol = mix(capeVelvet, goldTrimCol, clamp(max(outerTrim * 0.9, backStarMask), 0.0, 1.0)) * ao;
      } else if (mId == 12) {
        // 들꽃 화관 초록 잎사귀
        vec3 leafDark = toLinear(vec3(0.20, 0.52, 0.24));
        vec3 leafBright = toLinear(vec3(0.42, 0.76, 0.32));
        coreCol = (mix(leafDark, leafBright, 0.35 + 0.55 * wrap)
          + toLinear(vec3(0.68, 0.92, 0.42)) * rim * 0.24) * ao;
      } else if (mId == 13) {
        // 들꽃 화관 세이지 초록 덩굴
        coreCol = (toLinear(vec3(0.28, 0.56, 0.27)) * (0.44 + 0.64 * wrap)
          + toLinear(vec3(0.62, 0.84, 0.44)) * rim * 0.14) * ao;
      } else if (mId == 14) {
        // 들꽃 화관 8송이 파스텔 꽃잎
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
        coreCol = (toLinear(flCol) * (0.58 + 0.49 * wrap) + vec3(1.0, 0.98, 0.93) * rim * 0.19) * ao;
      } else {
        // 부유 별빛 입자 (mId == 10, uHat == 3 전용)
        float pulse = 0.92 + 0.12 * sin(uTime * 3.4);
        vec3 mote = toLinear(vec3(1.0, 0.90, 0.42));
        coreCol = mote * (0.78 + 0.34 * wrap) * pulse + vec3(1.0, 0.96, 0.80) * spec * 0.28;
      }
    }
    coreAlpha = 1.0;
  }

  // 별빛 플러시 볼류메트릭 솜털 외곽 셸 (왕관 아래로만 마스킹)
  float furLen = 0.044 * clamp(uFuzz, 0.0, 1.5);
  vec3 furAccum = vec3(0.0);
  float furAlpha = 0.0;

  if (furLen > 0.004 && minPlushD < furLen && grazeMask > 0.02) {
    vec3 pNear = ro + rd * minPlushT;
    vec3 gN = vec3(0.0);
    vec3 gNLoc = vec3(0.0, 0.0, 1.0);
    float jitter = hash12(gl_FragCoord.xy + uFragOffset);
    float span = (hitMat >= 0.0) ? min(0.075, furLen * 1.25) : 0.20;
    float t0 = (hitMat >= 0.0) ? max(tStart, tHit - span) : max(tStart, minPlushT - span * 0.5);
    float t1 = (hitMat >= 0.0) ? tHit : min(tEnd, minPlushT + span * 0.5);
    float dt = (t1 - t0) / 6.0;

    // 단일 sdPlushOnly 호출 루프: 0..3=그라디언트, 4..9=털 샘플링
    int furMax = 10 + min(uLoopZero, 0);
    for (int fIdx = 0; fIdx < 10; fIdx++) {
      if (fIdx >= furMax) break;
      vec3 evalF = vec3(0.0);
      vec3 tetF = vec3(0.0);
      if (fIdx < 4) {
        tetF = 0.004 * (2.0 * vec3(float(((fIdx + 3) >> 1) & 1), float((fIdx >> 1) & 1), float(fIdx & 1)) - 1.0);
        evalF = pNear + tetF;
      } else {
        float ts = t0 + (float(fIdx - 4) + jitter) * dt;
        evalF = ro + rd * ts;
      }

      float dp = sdPlushOnly(evalF, rig);

      if (fIdx < 4) {
        gN += tetF * dp;
        if (fIdx == 3) {
          gN = normalize(gN);
          gNLoc = normalize(toPoseDir(gN, rig));
        }
      } else if (dp > 0.0 && dp < furLen) {
        vec3 qs = toLocal(evalF, rig);
        float capMask = covered ? smoothstep(0.0, 0.16, brimY - qs.y) : 1.0;
        if (capMask > 0.01) {
          vec3 qSurf = qs - gNLoc * dp;
          float strand = smoothstep(0.26, 0.84, noise3(qSurf * vec3(76.0, 58.0, 76.0)));
          float tipLen = furLen * (0.25 + 0.75 * strand);
          float h = dp / max(tipLen, 0.001);
          if (h < 1.0) {
            float dens = (1.0 - smoothstep(0.10, 1.0, h)) * 0.34 * grazeMask * capMask;
            vec3 bCol = toLinear(plushColorAt(qSurf));
            float d1 = clamp((dot(gN, L1) + 0.38) / 1.38, 0.0, 1.0);
            float backRim = pow(clamp(dot(gN, L3) * 0.5 + 0.5, 0.0, 1.0), 1.6);
            vec3 hairCol = bCol * (0.72 + 0.42 * d1) + mix(bCol, vec3(1.0, 0.96, 0.82), 0.42) * backRim * 0.24;
            float a = dens * (1.0 - furAlpha);
            furAccum += hairCol * a;
            furAlpha += a;
            if (furAlpha > 0.92) break;
          }
        }
      }
    }
  }

  vec3 bodyPre = furAccum + coreCol * coreAlpha * (1.0 - furAlpha);
  float bodyA = furAlpha + coreAlpha * (1.0 - furAlpha);

  // 상태·트릭 연동 별빛 후광 (별 본체 SDF 외곽 소프트 글로우 + 캔버스 경계 감쇠)
  float haloBand = mix(0.15, 0.26, clamp(rig.auraBoost, 0.0, 1.0));
  float effHaloD = max(minPlushD - furLen * 0.35, 0.0);
  float haloAlpha = 0.0;
  if (effHaloD < haloBand) {
    float edge = 1.0 - smoothstep(0.0, haloBand, effHaloD);
    float softEdge = pow(edge, 1.85);
    float haloStrength = clamp(0.18 + rig.auraBoost * 0.62, 0.0, 0.88);
    float edgeFade = 1.0 - smoothstep(0.76, 0.98, max(abs(uv.x), abs(uv.y)));
    haloAlpha = softEdge * haloStrength * (uLightBg == 1 ? 0.46 : 0.66) * edgeFade;
  }
  vec3 haloPre = bodyPre + auraColLin * 1.25 * haloAlpha * (1.0 - bodyA);
  float haloOutA = bodyA + haloAlpha * (1.0 - bodyA);

  vec3 floorLin = toLinear(floorCol);
  vec3 outPre = haloPre + floorLin * floorAlpha * (1.0 - haloOutA);
  float outA = haloOutA + floorAlpha * (1.0 - haloOutA);

  vec3 outRgb = (outA > 0.001) ? (outPre / outA) : vec3(0.0);
  outRgb = pow(admiralToneCurve(outRgb), vec3(1.0 / 2.2));

#ifdef ADMIRAL_PROP_DEPTH
  // 같은 원근 카메라(near=1, far=8)의 깊이로 변환한다. 후광과 바닥은 소품을 가리지 않는다.
  float viewZ = (hitMat >= 0.0 ? tHit : minPlushT) * 2.55 / length(vec3(uv * 0.96, 2.55));
  gl_FragDepth = bodyA > 0.08 ? (8.0 / 7.0) * (1.0 - 1.0 / max(1.0, viewZ)) : 1.0;
#endif
  fragColor = vec4(outRgb, clamp(outA, 0.0, 1.0));
}
`;
