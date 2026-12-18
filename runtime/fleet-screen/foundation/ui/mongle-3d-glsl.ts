// Generated from assets/mongle by scripts/sync-mongle.mts. Do not edit.
import type { MongleActivity, MongleRole, MongleShape, MongleState, QuakerMorph } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

export type MongleRgb = readonly [number, number, number];
export const ACTIVITY_CYCLE_MS: Readonly<Record<MongleActivity | "default", number>> = {"default":1400,"think":1600,"read":2400,"edit":1200,"run":1400,"fetch":1600,"delegate":1600,"text":1600,"compact":1600,"background":2800};
export const FLEET_PASTEL_TONES: Readonly<Record<IdentityTone, MongleRgb>> = {"crimson":[0.89,0.6,0.57],"amber":[0.94,0.78,0.55],"moss":[0.67,0.84,0.61],"teal":[0.58,0.84,0.81],"cerulean":[0.58,0.78,0.93],"indigo":[0.68,0.69,0.92],"plum":[0.84,0.68,0.87],"rose":[0.92,0.66,0.76]};
export const HOLD_MS = 1200 as const;
export const MAX_GL_SIZE = 320 as const;
export const MONGLE_ACTIVITY_CODE: Readonly<Record<MongleActivity, number>> = {"think":1,"read":2,"edit":3,"run":4,"fetch":5,"delegate":6,"text":7,"compact":8,"background":9};
export const MONGLE_ROLE_CODE: Readonly<Record<MongleRole, number>> = {"commodore":0,"commander":1,"member":2};
export const MONGLE_SHAPE_CODE: Readonly<Record<MongleShape, number>> = {"bang":0,"gureum":1,"tteok":2,"kong":3,"mul":4,"kkot":5,"dol":6,"sat":7,"egg":8,"mandu":9};
export const MONGLE_STATE_CODE: Readonly<Record<MongleState, number>> = {"idle":0,"running":1,"awaiting":2,"decision":3,"review":4,"unseen":5,"done":6,"ended":7,"error":8,"fresh":9};
export const PHASE_STEP = 1.73 as const;
export const PITCH = 0.06 as const;
export const PLUSH_VIVID_TONES: Readonly<Record<IdentityTone, MongleRgb>> = {"crimson":[0.96,0.24,0.3],"amber":[0.99,0.67,0.14],"moss":[0.1,0.84,0.36],"teal":[0.1,0.8,0.76],"cerulean":[0.14,0.68,0.99],"indigo":[0.4,0.42,0.99],"plum":[0.94,0.3,0.82],"rose":[0.99,0.36,0.64]};
export const POSE_TRANSITION_MS = 380 as const;
export const QUAKER_MORPH_CODE: Readonly<Record<QuakerMorph, number>> = {"tori":1,"bori":2,"dori":3};
export const QUAKER_PASTEL_TONES: Readonly<Record<QuakerMorph, MongleRgb>> = {"tori":[0.67,0.84,0.61],"bori":[0.89,0.6,0.57],"dori":[0.58,0.78,0.93]};
export const TEMPO = [1,0.92,1.07,0.96,1.11,0.89,1.03,0.94,1.09,0.98,1.05,0.9,1.12,0.95,1.01,0.97,1.04,0.93] as const;
export const YAW = -0.24 as const;

/**
 * 몽글·진급 퀘이커 3D 아바타 공용 정점 셰이더(GLSL ES 3.00).
 *
 * 전체화면 삼각형과 `vUv`를 출력하고, 상태·활동·전이 블렌드에 따른 `AnimRig`와
 * 소품·배지 전이 파라미터를 정점 단계에서 계산해 `flat out`으로 프래그먼트 단계에 전달한다.
 */
export const VERT_SRC = `#version 300 es
precision highp float;
precision highp int;

uniform float uTime;
uniform float uTempo;
uniform float uPhase;
uniform float uTransBlend;
uniform int   uQuaker;
uniform int   uState;
uniform int   uActivity;
uniform int   uPrevState;
uniform int   uPrevActivity;
uniform int   uMini;
uniform int   uStatic;

out vec2 vUv;
flat out highp int uPropPasses;
flat out float uPropScaleIn;
flat out float uPropScaleOut;
flat out highp int uBadgePasses;
flat out float uBadgeScaleIn;
flat out float uBadgeScaleOut;
flat out vec4  uRig0; // offset.xyz, roll
flat out vec4  uRig1; // scale.xyz, yawAdd
flat out vec4  uRig2; // pitchAdd, eyeShift.xy, eyeBlink
flat out vec4  uRig3; // floorGlow, floorScale, floorShiftX, wingFlapL
flat out vec4  uRig4; // wingFlapR, wingFwdL, wingFwdR, reserved

const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
const float GLSL_PI = 3.14159;
const float GLSL_TAU = 6.28318;

struct MongleAnimRig {
  float offX;
  float offY;
  float offZ;
  float scaleX;
  float scaleY;
  float scaleZ;
  float roll;
  float yawAdd;
  float pitchAdd;
  float eyeX;
  float eyeY;
  float eyeBlink;
  float floorGlow;
  float floorScale;
  float floorShiftX;
  float wingFlapL;
  float wingFlapR;
  float wingFwdL;
  float wingFwdR;
};

MongleAnimRig computeAnimRigFor(
  int state,
  int activity,
  float t,
  int frozen,
  int quaker,
  int mini
) {
  MongleAnimRig r;
  r.offX = 0.0;
  r.offY = 0.0;
  r.offZ = 0.0;
  r.scaleX = 1.0;
  r.scaleY = 1.0;
  r.scaleZ = 1.0;
  r.roll = 0.0;
  r.yawAdd = 0.0;
  r.pitchAdd = 0.0;
  r.eyeX = 0.0;
  r.eyeY = 0.0;
  r.eyeBlink = 1.0;
  r.floorGlow = 0.0;
  r.floorScale = 1.0;
  r.floorShiftX = 0.0;
  r.wingFlapL = 0.0;
  r.wingFlapR = 0.0;
  r.wingFwdL = 0.0;
  r.wingFwdR = 0.0;

  if (frozen == 1) {
    // 정지 자세 — 움직임을 꺼도 상태와 활동의 실루엣은 읽힌다.
    if (state == 1) {
      if (activity == 1) { r.eyeX = -0.04; r.eyeY = 0.04; }
      else if (activity == 2) { r.eyeX = 0.0; r.eyeY = -0.04; }
      else if (activity == 3) { r.eyeX = -0.03; r.eyeY = -0.04; r.eyeBlink = 0.8; }
      else if (activity == 4) { r.scaleX = 1.05; r.scaleY = 0.93; r.scaleZ = 1.02; }
      else if (activity == 5) { r.eyeX = 0.04; r.eyeY = 0.025; }
      else if (activity == 6) { r.eyeX = 0.045; r.eyeY = 0.0; }
      else if (activity == 7) { r.eyeBlink = 0.76; }
      else if (activity == 8) { r.scaleX = 0.90; r.scaleY = 1.08; r.scaleZ = 0.94; r.eyeBlink = 0.36; }
      else if (activity == 9) { r.eyeBlink = 0.56; }
      if (quaker > 0 && mini == 0) {
        if (activity == 1) { r.wingFlapL = 0.22; r.wingFwdL = 0.58; r.wingFlapR = -0.14; r.wingFwdR = -0.05; }
        else if (activity == 2) { r.wingFlapL = -0.12; r.wingFlapR = 0.04; r.wingFwdL = 0.88; r.wingFwdR = 0.88; }
        else if (activity == 3) { r.wingFlapL = -0.14; r.wingFlapR = -0.04; r.wingFwdL = 0.82; r.wingFwdR = 0.78; }
        else if (activity == 4) { r.wingFlapL = 0.50; r.wingFlapR = 0.50; r.wingFwdL = 0.14; r.wingFwdR = 0.14; }
        else if (activity == 5) { r.wingFlapL = -0.18; r.wingFwdL = -0.10; r.wingFlapR = 0.14; r.wingFwdR = 0.62; }
        else if (activity == 6) { r.wingFlapL = -0.22; r.wingFwdL = -0.08; r.wingFlapR = 0.62; r.wingFwdR = -0.10; }
        else if (activity == 7) { r.wingFlapL = 0.30; r.wingFlapR = 0.04; r.wingFwdL = 0.45; r.wingFwdR = 0.32; }
        else if (activity == 8) { r.wingFlapL = 0.16; r.wingFlapR = 0.16; r.wingFwdL = 0.88; r.wingFwdR = 0.88; }
        else if (activity == 9) { r.wingFlapL = -0.16; r.wingFlapR = -0.16; r.wingFwdL = 0.08; r.wingFwdR = 0.08; }
      }
    } else if (state == 2) {
      r.eyeY = 0.04;
      r.floorGlow = 0.85;
    } else if (state == 3) {
      r.roll = -0.14;
      r.eyeX = -0.04;
      r.floorGlow = 0.85;
      r.floorShiftX = -0.10;
    } else if (state == 4) {
      r.scaleX = 0.95; r.scaleY = 1.07; r.scaleZ = 1.0;
      r.offY = 0.04;
      r.floorGlow = 0.92;
      r.floorScale = 1.15;
    } else if (state == 6 || state == 7) {
      r.scaleX = 1.06; r.scaleY = 0.92; r.scaleZ = 1.03;
      r.offY = -0.05;
    }
    return r;
  }

  if (quaker > 0) {
    float wAmp = (state == 1 || state == 2) ? 0.30 : ((state == 7 || state == 9) ? 0.03 : 0.14);
    float wSpd = (state == 1 || state == 2) ? 6.8 : 3.2;
    float baseFlap = sin(t * wSpd) * wAmp;
    r.wingFlapL = baseFlap;
    r.wingFlapR = baseFlap;
  }

  if (mini == 1) {
    if (state == 1) {
      float b = sin(t * 4.4);
      r.scaleX = 1.0 + b * 0.06;
      r.scaleY = 1.0 - b * 0.07;
      r.scaleZ = 1.0 + b * 0.04;
    }
    return r;
  }

  if (state == 0) {
    float breath = sin(t * 2.1);
    r.scaleX = 1.0 + breath * 0.022;
    r.scaleY = 1.0 - breath * 0.024;
    r.scaleZ = 1.0 + breath * 0.015;
    r.offY = sin(t * 1.45) * 0.030;
    r.roll = sin(t * 1.15) * 0.042;
    r.yawAdd = sin(t * 0.9) * 0.055;
    float bt = fract(t / 4.8);
    if (bt > 0.92 && bt < 0.98) {
      float bp = sin(((bt - 0.92) / 0.06) * GLSL_PI);
      r.eyeBlink = mix(1.0, 0.10, bp);
    }
  } else if (state == 1) {
    r.roll = sin(t * 1.65) * 0.065;
    if (activity == 0) {
      float cyc = fract(t / 3.8);
      if (cyc < 0.72) {
        float b = sin((cyc / 0.72) * GLSL_PI * 4.0);
        r.scaleX = 1.0 + b * 0.06;
        r.scaleY = 1.0 - b * 0.07;
        r.scaleZ = 1.0 + b * 0.04;
        r.offY = max(0.0, -b) * 0.05;
      } else {
        float hp = (cyc - 0.72) / 0.28;
        float jump = sin(hp * GLSL_PI);
        r.offY = jump * 0.19;
        r.scaleX = 1.0 - jump * 0.07;
        r.scaleY = 1.0 + jump * 0.09;
        r.scaleZ = 1.0 - jump * 0.05;
      }
      r.eyeX = sin(t * 1.7) * 0.045;
      r.eyeY = cos(t * 1.1) * 0.015;
      float bt = fract(t / 4.2);
      if (bt > 0.92 && bt < 0.98) r.eyeBlink = 0.12;
    } else if (activity == 1) {
      float w = sin(t * 2.2);
      r.roll = -0.14 + w * 0.06;
      r.pitchAdd = -0.06;
      r.scaleX = 1.0 + w * 0.025;
      r.scaleY = 1.0 - w * 0.025;
      r.eyeX = sin(t * 1.5) * 0.045;
      r.eyeY = 0.045;
      if (quaker > 0) {
        r.wingFlapL = 0.16 + abs(sin(t * 4.5)) * 0.22;
        r.wingFwdL = 0.58;
        r.wingFlapR = -0.14 + w * 0.05;
        r.wingFwdR = -0.05;
      }
    } else if (activity == 2) {
      float scan = sin(t * 2.6);
      r.pitchAdd = 0.08 + sin(t * 5.2) * 0.025;
      r.scaleX = 1.02;
      r.scaleY = 0.98;
      r.eyeX = scan * 0.055;
      r.eyeY = -0.04;
      if (quaker > 0) {
        r.wingFlapL = -0.12;
        r.wingFwdL = 0.88;
        r.wingFlapR = -0.10 + max(0.0, sin(t * 2.8)) * 0.26;
        r.wingFwdR = 0.88;
      }
    } else if (activity == 3) {
      float w = sin(t * 7.8);
      r.scaleX = 1.0 + w * 0.075;
      r.scaleY = 1.0 - w * 0.085;
      r.scaleZ = 1.0 + w * 0.04;
      r.offY = max(0.0, -w) * 0.045;
      r.eyeX = -0.02;
      r.eyeY = -0.035;
      r.eyeBlink = 0.82;
      if (quaker > 0) {
        r.wingFlapL = -0.14;
        r.wingFwdL = 0.82;
        r.wingFlapR = -0.06 + cos(t * 11.0) * 0.13;
        r.wingFwdR = 0.78 + sin(t * 14.0) * 0.07;
      }
    } else if (activity == 4) {
      float p = fract(t * 0.85);
      float j = max(0.0, sin(p * GLSL_PI));
      float sq = sin(p * GLSL_TAU);
      r.offY = (j > 0.0 ? pow(j, 0.85) : 0.0) * 0.22;
      r.scaleX = 1.0 - sq * 0.09;
      r.scaleY = 1.0 + sq * 0.10;
      r.scaleZ = 1.0 - sq * 0.06;
      r.eyeBlink = (p < 0.18 || p > 0.82) ? 0.45 : 1.0;
      if (quaker > 0) {
        float pump = 0.28 + sin(t * 11.0) * 0.44;
        r.wingFlapL = pump;
        r.wingFlapR = pump;
        r.wingFwdL = 0.14;
        r.wingFwdR = 0.14;
      }
    } else if (activity == 5) {
      float sc = sin(t * 2.6);
      r.offX = sc * 0.11;
      r.yawAdd = sc * 0.22;
      r.scaleX = 0.97;
      r.scaleY = 1.04;
      r.eyeX = sc * 0.055;
      r.eyeY = 0.025;
      if (quaker > 0) {
        r.wingFlapL = -0.18;
        r.wingFwdL = -0.10;
        r.wingFlapR = 0.14 + sc * 0.08;
        r.wingFwdR = 0.62;
      }
    } else if (activity == 6) {
      float w = sin(t * 4.2);
      r.offY = max(0.0, w) * 0.09;
      r.scaleX = 1.0 - w * 0.05;
      r.scaleY = 1.0 + w * 0.06;
      r.yawAdd = 0.14;
      r.eyeX = 0.045;
      r.eyeY = 0.01;
      if (quaker > 0) {
        r.wingFlapL = -0.22;
        r.wingFwdL = -0.08;
        r.wingFlapR = 0.56 + sin(t * 7.0) * 0.26;
        r.wingFwdR = -0.10;
      }
    } else if (activity == 7) {
      float talk = abs(sin(t * 5.8));
      r.offY = talk * 0.065;
      r.scaleX = 1.0 - talk * 0.035;
      r.scaleY = 1.0 + talk * 0.045;
      r.eyeBlink = 0.78;
      if (quaker > 0) {
        float gL = max(0.0, sin(t * 5.8));
        float gR = max(0.0, -sin(t * 5.8));
        r.wingFlapL = 0.05 + gL * 0.42;
        r.wingFlapR = 0.05 + gR * 0.42;
        r.wingFwdL = 0.38 + gL * 0.20;
        r.wingFwdR = 0.38 + gR * 0.20;
      }
    } else if (activity == 8) {
      float sq = 0.5 + 0.5 * sin(t * 3.8);
      r.scaleX = mix(1.05, 0.84, sq);
      r.scaleY = mix(0.95, 1.12, sq);
      r.scaleZ = mix(1.02, 0.90, sq);
      r.roll = sin(t * 1.9) * 0.16;
      r.eyeBlink = mix(0.9, 0.32, sq);
      if (quaker > 0) {
        float wf = mix(-0.08, 0.26, sq);
        float wd = mix(0.30, 1.10, sq);
        r.wingFlapL = wf;
        r.wingFlapR = wf;
        r.wingFwdL = wd;
        r.wingFwdR = wd;
      }
    } else {
      // background: 느린 호흡과 반쯤 감은 눈
      float bg = sin(t * 2.2);
      r.scaleX = 1.0 + bg * 0.045;
      r.scaleY = 1.0 - bg * 0.05;
      r.scaleZ = 1.0 + bg * 0.02;
      r.eyeBlink = 0.56;
      if (quaker > 0) {
        float bf = -0.16 + bg * 0.06;
        r.wingFlapL = bf;
        r.wingFlapR = bf;
        r.wingFwdL = 0.08;
        r.wingFwdR = 0.08;
      }
    }
  } else if (state == 2) {
    float cyc = fract(t / 2.2);
    float hop = 0.0;
    if (cyc < 0.22) hop = sin((cyc / 0.22) * GLSL_PI);
    else if (cyc > 0.26 && cyc < 0.44) hop = sin(((cyc - 0.26) / 0.18) * GLSL_PI) * 0.62;
    r.offY = hop * 0.22;
    r.scaleX = 1.0 - hop * 0.08;
    r.scaleY = 1.0 + hop * 0.10;
    r.scaleZ = 1.0 - hop * 0.05;
    r.eyeY = 0.04;
    r.floorGlow = 0.95 - hop * 0.45;
    r.floorScale = 1.05 - hop * 0.30;
  } else if (state == 3) {
    float sw = sin(t * 2.0);
    r.roll = sw * 0.19;
    r.yawAdd = sw * 0.12;
    r.eyeX = sw * 0.04;
    r.eyeY = 0.01;
    r.floorGlow = 0.85;
    r.floorShiftX = -sw * 0.12;
  } else if (state == 4) {
    float pr = 0.5 + 0.5 * sin(t * 2.1);
    r.scaleX = mix(1.03, 0.93, pr);
    r.scaleY = mix(0.96, 1.09, pr);
    r.offY = pr * 0.07;
    r.floorGlow = mix(0.65, 1.0, pr);
    r.floorScale = mix(0.95, 1.22, pr);
  } else if (state == 5) {
    float b = sin(t * 2.5);
    r.offY = b * 0.045 + 0.02;
    r.scaleX = 1.0 - b * 0.025;
    r.scaleY = 1.0 + b * 0.03;
    r.roll = sin(t * 1.4) * 0.05;
  } else if (state == 6) {
    float b = sin(t * 1.5);
    r.scaleX = 1.07 + b * 0.015;
    r.scaleY = 0.91 - b * 0.015;
    r.scaleZ = 1.04;
    r.offY = -0.05;
  } else if (state == 7) {
    float sl = sin(t * 1.15);
    r.scaleX = 1.05 + sl * 0.03;
    r.scaleY = 0.92 - sl * 0.03;
    r.scaleZ = 1.03;
    r.offY = -0.06;
    r.pitchAdd = 0.08;
  } else if (state == 8) {
    float cyc = fract(t / 2.6);
    if (cyc < 0.22) {
      r.offX = sin(cyc * 95.0) * 0.055 * (1.0 - cyc / 0.22);
      r.roll = sin(cyc * 70.0) * 0.07;
    }
    r.scaleX = 1.02;
    r.scaleY = 0.97;
  }

  return r;
}

MongleAnimRig computeMongleAnimRig() {
  float t = (uTime + uPhase) / max(uTempo, 0.5);
  MongleAnimRig curr = computeAnimRigFor(uState, uActivity, t, uStatic, uQuaker, uMini);
  if (uStatic == 1 || uTransBlend >= 0.999 || (uPrevState == uState && uPrevActivity == uActivity)) {
    return curr;
  }
  MongleAnimRig prev = computeAnimRigFor(uPrevState, uPrevActivity, t, uStatic, uQuaker, uMini);
  float k = smoothstep(0.0, 1.0, clamp(uTransBlend, 0.0, 1.0));
  MongleAnimRig outRig;
  outRig.offX = mix(prev.offX, curr.offX, k);
  outRig.offY = mix(prev.offY, curr.offY, k);
  outRig.offZ = mix(prev.offZ, curr.offZ, k);
  outRig.scaleX = mix(prev.scaleX, curr.scaleX, k);
  outRig.scaleY = mix(prev.scaleY, curr.scaleY, k);
  outRig.scaleZ = mix(prev.scaleZ, curr.scaleZ, k);
  outRig.roll = mix(prev.roll, curr.roll, k);
  outRig.yawAdd = mix(prev.yawAdd, curr.yawAdd, k);
  outRig.pitchAdd = mix(prev.pitchAdd, curr.pitchAdd, k);
  outRig.eyeX = mix(prev.eyeX, curr.eyeX, k);
  outRig.eyeY = mix(prev.eyeY, curr.eyeY, k);
  outRig.eyeBlink = mix(prev.eyeBlink, curr.eyeBlink, k);
  outRig.floorGlow = mix(prev.floorGlow, curr.floorGlow, k);
  outRig.floorScale = mix(prev.floorScale, curr.floorScale, k);
  outRig.floorShiftX = mix(prev.floorShiftX, curr.floorShiftX, k);
  outRig.wingFlapL = mix(prev.wingFlapL, curr.wingFlapL, k);
  outRig.wingFlapR = mix(prev.wingFlapR, curr.wingFlapR, k);
  outRig.wingFwdL = mix(prev.wingFwdL, curr.wingFwdL, k);
  outRig.wingFwdR = mix(prev.wingFwdR, curr.wingFwdR, k);
  return outRig;
}

bool hasActivityProps(int state, int activity, int quaker) {
  if (state != 1 || activity == 0 || activity == 9) return false;
  if (quaker > 0) {
    return activity == 1 || activity == 2 || activity == 3 || activity == 5 || activity == 6 || activity == 7;
  }
  return true;
}

bool isBadgeState(int state) {
  return state == 5 || state == 7 || state == 8;
}

void main() {
  vec2 p = P[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);

  MongleAnimRig rig = computeMongleAnimRig();

  bool hasStateProps = hasActivityProps(uState, uActivity, uQuaker);
  bool hasPrevProps = hasActivityProps(uPrevState, uPrevActivity, uQuaker);
  bool propsBlending = (uStatic == 0 && uTransBlend < 0.999 && (uPrevState != uState || uPrevActivity != uActivity));
  int propPasses = 0;
  float propScaleIn = 1.0;
  float propScaleOut = 0.0;
  if (uMini == 0) {
    if (!propsBlending) {
      if (hasStateProps) propPasses = 1;
    } else if (hasStateProps || hasPrevProps) {
      float tb = smoothstep(0.0, 1.0, clamp(uTransBlend, 0.0, 1.0));
      propPasses = 2;
      propScaleIn = smoothstep(0.25, 1.0, tb);
      propScaleOut = 1.0 - smoothstep(0.0, 0.65, tb);
    }
  }

  bool badgeBlending = (uStatic == 0 && uTransBlend < 0.999 && uPrevState != uState);
  int badgePasses = 0;
  float badgeScaleIn = 1.0;
  float badgeScaleOut = 0.0;
  if (uMini == 0) {
    if (!badgeBlending) {
      if (isBadgeState(uState)) badgePasses = 1;
    } else if (isBadgeState(uState) || isBadgeState(uPrevState)) {
      float tb = smoothstep(0.0, 1.0, clamp(uTransBlend, 0.0, 1.0));
      badgePasses = 2;
      badgeScaleIn = smoothstep(0.25, 1.0, tb);
      badgeScaleOut = 1.0 - smoothstep(0.0, 0.65, tb);
    }
  }

  uPropPasses = propPasses;
  uPropScaleIn = propScaleIn;
  uPropScaleOut = propScaleOut;
  uBadgePasses = badgePasses;
  uBadgeScaleIn = badgeScaleIn;
  uBadgeScaleOut = badgeScaleOut;
  uRig0 = vec4(rig.offX, rig.offY, rig.offZ, rig.roll);
  uRig1 = vec4(rig.scaleX, rig.scaleY, rig.scaleZ, rig.yawAdd);
  uRig2 = vec4(rig.pitchAdd, rig.eyeX, rig.eyeY, rig.eyeBlink);
  uRig3 = vec4(rig.floorGlow, rig.floorScale, rig.floorShiftX, rig.wingFlapL);
  uRig4 = vec4(rig.wingFlapR, rig.wingFwdL, rig.wingFwdR, 0.0);
}
`;

/**
 * 몽글·진급 퀘이커 3D 아바타 공용 프래그먼트 셰이더(GLSL ES 3.00) 및 SDF 조형 원천.
 *
 * `MONGLE_SDF_MATH_GLSL`·`MONGLE_BODY_GLSL`은 기존 `@fleet-console/ui/mongle-3d-glsl` 원문을
 * 한 글자도 바꾸지 않고 유지하며, `buildFragSrc`는 정점 단계(`vertex.ts`)에서 계산된
 * `uRig0..3`과 소품·배지 전이 파라미터를 `flat in`으로 받는다.
 */

export const MONGLE_SDF_MATH_GLSL = /* glsl */ `
mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i + vec3(0.0,0.0,0.0)), hash13(i + vec3(1.0,0.0,0.0)), f.x),
        mix(hash13(i + vec3(0.0,1.0,0.0)), hash13(i + vec3(1.0,1.0,0.0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0.0,0.0,1.0)), hash13(i + vec3(1.0,0.0,1.0)), f.x),
        mix(hash13(i + vec3(0.0,1.0,1.0)), hash13(i + vec3(1.0,1.0,1.0)), f.x), f.y),
    f.z
  );
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

float sdSphere(vec3 p, float r) { return length(p) - r; }

float sdEllipsoid(vec3 p, vec3 r) {
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-5);
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

float sdRoundCone(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 ba = b - a;
  float l2 = dot(ba, ba);
  float rr = r1 - r2;
  float a2 = l2 - rr * rr;
  float il2 = 1.0 / max(l2, 1e-5);
  vec3 pa = p - a;
  float y = dot(pa, ba);
  float z = y - l2;
  vec3 d = pa * l2 - ba * y;
  float x2 = dot(d, d);
  float y2 = y * y * l2;
  float z2 = z * z * l2;
  float k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) return sqrt(x2 + z2) * il2 - r2;
  if (sign(y) * a2 * y2 < k) return sqrt(x2 + y2) * il2 - r1;
  return (sqrt(max(x2 * a2 * il2, 0.0)) + y * rr) * il2 - r1;
}

float sdSeg2(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}

float sdRoundedBox2(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdStar5_2D(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}
`;

export const MONGLE_BODY_GLSL = /* glsl */ `
float sdMongleBody(vec3 p, int shp) {
  if (shp == 0) {
    vec3 q = p;
    q.y += 0.035 * (1.0 - smoothstep(-0.55, 0.35, q.y));
    return sdEllipsoid(q, vec3(0.68, 0.62, 0.54));
  } else if (shp == 1) {
    float d = sdSphere(p - vec3(0.0, 0.22, 0.0), 0.42);
    d = smin(d, sdSphere(p - vec3(-0.36, -0.08, 0.02), 0.39), 0.22);
    d = smin(d, sdSphere(p - vec3( 0.36, -0.08, 0.02), 0.39), 0.22);
    d = smin(d, sdSphere(p - vec3(0.0, -0.18, 0.04), 0.40), 0.22);
    d = smin(d, sdSphere(p - vec3(0.0,  0.00,-0.12), 0.38), 0.24);
    return d;
  } else if (shp == 2) {
    vec3 q = p;
    float bulge = 0.045 * cos(clamp(q.x * 2.2, -1.5, 1.5)) * cos(clamp(q.y * 2.2, -1.5, 1.5));
    return sdRoundBox(q, vec3(0.39, 0.36, 0.21), 0.27) - bulge;
  } else if (shp == 3) {
    vec3 q = p;
    q.xy = rot2(-0.18) * q.xy;
    q.y -= 0.14 * q.x * q.x;
    q.z *= 1.18;
    return sdCapsule(q, vec3(-0.26, 0.0, 0.0), vec3(0.26, 0.0, 0.0), 0.43) * 0.85;
  } else if (shp == 4) {
    float d1 = sdEllipsoid(p - vec3(0.0, -0.16, 0.0), vec3(0.62, 0.48, 0.50));
    float d2 = sdRoundCone(p, vec3(0.0, -0.12, 0.0), vec3(0.0, 0.62, 0.0), 0.44, 0.10);
    return smin(d1, d2, 0.28);
  } else if (shp == 5) {
    float d = sdEllipsoid(p, vec3(0.46, 0.46, 0.37));
    for (int i = 0; i < 5; i++) {
      float a = 1.5707963 + float(i) * 1.2566371;
      vec3 c = vec3(cos(a) * 0.37, sin(a) * 0.37, 0.0);
      float pet = sdEllipsoid(p - c, vec3(0.33, 0.33, 0.31));
      d = smin(d, pet, 0.18);
    }
    return d;
  } else if (shp == 6) {
    vec3 q = p;
    q.xy = rot2(-0.22) * q.xy;
    q.y += 0.04 * sin(q.x * 2.5);
    return sdEllipsoid(q, vec3(0.73, 0.54, 0.47));
  } else if (shp == 7) {
    float d = sdEllipsoid(p, vec3(0.50, 0.50, 0.38));
    for (int i = 0; i < 6; i++) {
      float a = 1.5707963 + float(i) * 1.0471975;
      vec3 c = vec3(cos(a) * 0.44, sin(a) * 0.44, 0.0);
      float lobe = sdEllipsoid(p - c, vec3(0.26, 0.26, 0.28));
      d = smin(d, lobe, 0.15);
    }
    return d;
  } else if (shp == 8) {
    float tap = mix(1.12, 0.78, smoothstep(-0.68, 0.68, p.y));
    vec3 q = vec3(p.x / tap, p.y, p.z / tap);
    return sdEllipsoid(q, vec3(0.56, 0.69, 0.50)) * 0.78;
  } else if (shp == 9) {
    float base = sdRoundBox(p - vec3(0.0, -0.23, 0.0), vec3(0.45, 0.15, 0.28), 0.22);
    float dome = sdEllipsoid(p - vec3(0.0,  0.03, 0.0), vec3(0.61, 0.54, 0.47));
    float pleat = sdEllipsoid(p - vec3(0.0, 0.54, 0.0), vec3(0.22, 0.10, 0.11));
    return smin(smin(base, dome, 0.24), pleat, 0.12);
  } else {
    vec3 pq = p - vec3(0.0, 0.08, 0.0);
    float head = sdSphere(pq - vec3(0.0, -0.05, 0.0), 0.50);
    float chL  = sdSphere(pq - vec3(-0.22, -0.21, 0.13), 0.27);
    float chR  = sdSphere(pq - vec3( 0.22, -0.21, 0.13), 0.27);
    float bust = sdEllipsoid(pq - vec3(0.0, -0.54, -0.03), vec3(0.42, 0.32, 0.36));
    float d = smin(head, smin(chL, chR, 0.16), 0.18);
    d = smin(d, bust, 0.16);
    return d;
  }
}

float shapeCrownY(int shp) {
  if (shp == 0) return 0.62;
  if (shp == 1) return 0.64;
  if (shp == 2) return 0.63;
  if (shp == 3) return 0.50;
  if (shp == 4) return 0.68;
  if (shp == 5) return 0.69;
  if (shp == 6) return 0.55;
  if (shp == 7) return 0.69;
  if (shp == 8) return 0.69;
  return 0.61;
}

vec2 opU(vec2 a, vec2 b) { return a.x < b.x ? a : b; }
`;

/**
 * 프래그먼트 셰이더 변형 생성기 (`IS_QUAKER`: 0=일반 몽글, 1=진급 퀘이커).
 *
 * Windows ANGLE(Direct3D11/FXC)는 모든 헬퍼 함수를 인라인 전개하고 소형 고정 루프를 풀어 쓰므로,
 * `mapScene`·`sdPlushOnly` 호출을 단일 비전개 루프로 통합하고 전처리기로 미사용 분기를 제거하며
 * 균일(uniform) 기반 `AnimRig` 계산은 정점 단계(`vertex.ts`)로 옮겨 `flat in`으로 받아 링크 시간 폭발과 GPU 프로세스 행을 막는다.
 */
export function buildFragSrc(isQuaker: boolean): string {
  return `#version 300 es
#define IS_QUAKER ${isQuaker ? 1 : 0}
precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform float uTime;
uniform float uTempo;
uniform float uPhase;
uniform float uFuzz;
uniform float uYaw;
uniform float uPitch;
uniform int   uShape;     // 0..9 mongle shapes, 10 = quaker
uniform int   uQuaker;    // 0=none, 1=tori, 2=bori, 3=dori
uniform int   uState;     // 0=idle,1=run,2=await,3=dec,4=rev,5=unseen,6=done,7=ended,8=err,9=fresh
uniform int   uActivity;  // 0=def,1=think,2=read,3=edit,4=run,5=fetch,6=delegate,7=text,8=compact,9=background
uniform int   uPrevState;
uniform int   uPrevActivity;
uniform int   uRole;      // 0=commodore, 1=commander, 2=member
uniform int   uMini;      // 1 = mini tier (<=12px, simple squish without props/badges)
uniform int   uStatic;    // 1 = frozen resting pose (reduced-motion / still transcript marker)
uniform int   uLightBg;   // 1 = light theme ambient lift
uniform vec3  uBaseCol;
uniform vec2  uFragOffset; // atlas slot -> legacy 320px canvas pixel coords (keeps fur jitter identical)
uniform int   uLoopZero;   // 항상 0 — FXC가 루프를 강제 전개(unroll)하지 못하게 막는 가드
flat in highp int   uPropPasses;
flat in float uPropScaleIn;
flat in float uPropScaleOut;
flat in highp int   uBadgePasses;
flat in float uBadgeScaleIn;
flat in float uBadgeScaleOut;
flat in vec4  uRig0; // offset.xyz, roll
flat in vec4  uRig1; // scale.xyz, yawAdd
flat in vec4  uRig2; // pitchAdd, eyeShift.xy, eyeBlink
flat in vec4  uRig3; // floorGlow, floorScale, floorShiftX, wingFlapL
flat in vec4  uRig4; // wingFlapR, wingFwdL, wingFwdR, reserved

${MONGLE_SDF_MATH_GLSL}

struct AnimRig {
  vec3  offset;
  vec3  scale;
  float roll;
  float yawAdd;
  float pitchAdd;
  vec2  eyeShift;
  float eyeBlink;
  float floorGlow;
  float floorScale;
  float floorShiftX;
  float wingFlapL;
  float wingFlapR;
  float wingFwdL;
  float wingFwdR;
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
  r.floorGlow = uRig3.x;
  r.floorScale = uRig3.y;
  r.floorShiftX = uRig3.z;
  r.wingFlapL = uRig3.w;
  r.wingFlapR = uRig4.x;
  r.wingFwdL = uRig4.y;
  r.wingFwdR = uRig4.z;
  return r;
}

#if IS_QUAKER == 1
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

vec2 opU(vec2 a, vec2 b) { return a.x < b.x ? a : b; }
#else
${MONGLE_BODY_GLSL}
#endif

vec3 toLocal(vec3 p, AnimRig rig) {
  vec3 q = p - rig.offset;
  q.xz = rot2(-rig.yawAdd) * q.xz;
  q.yz = rot2(-rig.pitchAdd) * q.yz;
  q.xy = rot2(-rig.roll) * q.xy;
  q /= rig.scale;
  return q;
}

float sdPlushOnly(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
#if IS_QUAKER == 1
  float d = sdQuakerBody(q) * sMin;
  vec3 pq = q - vec3(0.0, 0.08, 0.0);
  vec3 wl = pq - vec3(-0.44, -0.43, -0.03);
  wl.xz = rot2(-rig.wingFwdL) * wl.xz;
  wl.xy = rot2(0.28 - rig.wingFlapL) * wl.xy;
  float dwL = sdEllipsoid(wl - vec3(-0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  vec3 wr = pq - vec3(0.44, -0.43, -0.03);
  wr.xz = rot2(rig.wingFwdR) * wr.xz;
  wr.xy = rot2(-0.28 + rig.wingFlapR) * wr.xy;
  float dwR = sdEllipsoid(wr - vec3(0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  return min(d, min(dwL, dwR));
#else
  return sdMongleBody(q, uShape) * sMin;
#endif
}

float thoughtBubbleScale(float cyc, float inA, float inB, float outA, float outB, float bounceAmp) {
  if (cyc < inA || cyc > outB) return 0.0;
  float popIn = smoothstep(inA, inB, cyc);
  float elastic = popIn + sin(popIn * 3.1415926) * bounceAmp * (1.0 - smoothstep(inB, inB + 0.09, cyc));
  float shrinkOut = 1.0 - smoothstep(outA, outB, cyc);
  return max(0.0, elastic * shrinkOut);
}

#if IS_QUAKER == 1
vec2 mapActivityProps(vec2 res, vec3 q, float sMin, float t, int state, int activity, float propScale) {
  if (state != 1 || activity == 0 || propScale <= 0.02) return res;
  float ps = clamp(propScale, 0.02, 1.2);
  if (activity == 1) {
    // 생각 중 말풍선 1→2→3 (제독 모자·볼 바깥쪽 배치로 모자·날개 간섭 방지)
    float cyc = fract(t * 0.42);
    float b1 = (uStatic == 1) ? 1.0 : thoughtBubbleScale(cyc, 0.02, 0.15, 0.80, 0.92, 0.22);
    float b2 = (uStatic == 1) ? 1.0 : thoughtBubbleScale(cyc, 0.20, 0.34, 0.83, 0.95, 0.24);
    float b3 = (uStatic == 1) ? 1.0 : thoughtBubbleScale(cyc, 0.38, 0.54, 0.86, 0.98, 0.28);
    float s1 = b1 * ps;
    float s2 = b2 * ps;
    float s3 = b3 * ps;
    float pulse = (uStatic == 1) ? 0.0 : sin(t * 3.8) * 0.022;
    float cloudBounce = (uStatic == 1) ? 0.0 : sin(clamp((cyc - 0.38) / 0.16, 0.0, 1.0) * 3.1415926) * 0.032;
    float dBub = 1e5;
    if (s1 > 0.02) dBub = min(dBub, sdSphere(q - vec3(0.54, 0.30 + pulse, 0.26), 0.048 * s1));
    if (s2 > 0.02) dBub = min(dBub, sdSphere(q - vec3(0.67, 0.48 + pulse * 1.4, 0.24), 0.072 * s2));
    if (s3 > 0.02) dBub = min(dBub, sdSphere(q - vec3(0.81, 0.65 + pulse * 1.8 + cloudBounce, 0.22), 0.105 * s3));
    if (dBub < 1e4) res = opU(res, vec2(dBub * sMin, 3.0));
  } else if (activity == 2) {
    // 읽기 책 — 부리 아래·가슴 앞으로 내려 양 날개가 바깥쪽에서 감싸도록 배치
    vec3 bp = (q - vec3(0.0, -0.48, 0.58)) / ps;
    bp.yz = rot2(0.32) * bp.yz;
    vec3 pL = bp - vec3(-0.175, 0.0, 0.02); pL.xz = rot2(-0.28) * pL.xz;
    vec3 pR = bp - vec3( 0.175, 0.0, 0.02); pR.xz = rot2( 0.28) * pR.xz;
    float book = min(sdRoundBox(pL, vec3(0.165, 0.130, 0.018), 0.015),
                     sdRoundBox(pR, vec3(0.165, 0.130, 0.018), 0.015)) * ps;
    res = opU(res, vec2(book * sMin, 3.0));
  } else if (activity == 3) {
    // 편집 메모장 + 연필 — 부리 아래로 낮추고 오른 날개 박자에 맞춰 필기
    vec3 np = (q - vec3(-0.28, -0.50, 0.56)) / ps;
    np.yz = rot2(0.22) * np.yz;
    float pad = sdRoundBox(np, vec3(0.185, 0.130, 0.020), 0.016) * ps;
    res = opU(res, vec2(pad * sMin, 3.0));
    vec3 sc = (uStatic == 1) ? vec3(0.0) : vec3(sin(t * 14.0) * 0.045, cos(t * 11.0) * 0.032, 0.0);
    vec3 pp = (q - (vec3(0.14, -0.39, 0.60) + sc)) / ps;
    pp.xy = rot2(-0.72) * pp.xy;
    float pencil = sdCapsule(pp, vec3(-0.22, 0.0, 0.0), vec3(0.22, 0.0, 0.0), 0.044) * ps;
    res = opU(res, vec2(pencil * sMin, 6.0));
  } else if (activity == 5) {
    // 탐색 망원경 — 모자 챙 아래·오른 볼 옆 시선 높이에 배치, 오른 날개가 아래에서 받침
    vec3 tp = (q - vec3(0.46, -0.02, 0.44)) / ps;
    tp.xy = rot2(0.28 + ((uStatic == 1) ? 0.0 : sin(t * 2.6) * 0.22)) * tp.xy;
    float tube = sdRoundCone(tp, vec3(-0.16, 0.0, 0.0), vec3(0.28, 0.0, 0.0), 0.055, 0.095) * ps;
    float lens = sdEllipsoid(tp - vec3(0.29, 0.0, 0.0), vec3(0.032, 0.090, 0.090)) * ps;
    res = opU(res, vec2(tube * sMin, 5.0));
    res = opU(res, vec2(lens * sMin, 3.0));
  } else if (activity == 6) {
    // 위임 지휘봉 — 오른 날개 위 바깥쪽에서 흔들어 모자·볼·날개 간섭 없이 지시 실루엣 강조
    vec3 wp = (q - vec3(0.58, -0.14, 0.26)) / ps;
    wp.xy = rot2(-0.55 + ((uStatic == 1) ? -0.12 : sin(t * 6.5) * 0.30)) * wp.xy;
    float rod = sdCapsule(wp, vec3(0.0, 0.0, 0.0), vec3(0.0, 0.34, 0.0), 0.028) * ps;
    float tip = sdSphere(wp - vec3(0.0, 0.36, 0.0), 0.062) * ps;
    res = opU(res, vec2(rod * sMin, 4.0));
    res = opU(res, vec2(tip * sMin, 3.0));
  } else if (activity == 7) {
    // 말하기 말풍선 — 제독 모자 크라운 오른쪽 바깥 배치
    vec3 sp = (q - vec3(0.74, 0.50 + ((uStatic == 1) ? 0.0 : sin(t * 4.2) * 0.03), 0.24)) / ps;
    float bub = sdRoundBox(sp, vec3(0.15, 0.085, 0.038), 0.075);
    float tail = sdSphere(sp - vec3(-0.12, -0.12, 0.0), 0.050);
    res = opU(res, vec2(smin(bub, tail, 0.045) * ps * sMin, 3.0));
  }
  return res;
}
#else
vec2 mapActivityProps(vec2 res, vec3 q, float sMin, float t, int state, int activity, float propScale) {
  if (state != 1 || activity == 0 || propScale <= 0.02) return res;
  float ps = clamp(propScale, 0.02, 1.2);
  if (activity == 1) {
    // 생각 중 말풍선 1→2→3 점진적 생성 루프 (약 2.4초 주기, uStatic==1일 땐 3개 정지 표시)
    float cyc = fract(t * 0.42);
    float b1 = (uStatic == 1) ? 1.0 : thoughtBubbleScale(cyc, 0.02, 0.15, 0.80, 0.92, 0.22);
    float b2 = (uStatic == 1) ? 1.0 : thoughtBubbleScale(cyc, 0.20, 0.34, 0.83, 0.95, 0.24);
    float b3 = (uStatic == 1) ? 1.0 : thoughtBubbleScale(cyc, 0.38, 0.54, 0.86, 0.98, 0.28);
    float s1 = b1 * ps;
    float s2 = b2 * ps;
    float s3 = b3 * ps;
    float pulse = (uStatic == 1) ? 0.0 : sin(t * 3.8) * 0.022;
    float cloudBounce = (uStatic == 1) ? 0.0 : sin(clamp((cyc - 0.38) / 0.16, 0.0, 1.0) * 3.1415926) * 0.032;
    float dBub = 1e5;
    if (s1 > 0.02) dBub = min(dBub, sdSphere(q - vec3(0.46, 0.42 + pulse, 0.24), 0.048 * s1));
    if (s2 > 0.02) dBub = min(dBub, sdSphere(q - vec3(0.58, 0.56 + pulse * 1.4, 0.22), 0.072 * s2));
    if (s3 > 0.02) dBub = min(dBub, sdSphere(q - vec3(0.74, 0.72 + pulse * 1.8 + cloudBounce, 0.20), 0.105 * s3));
    if (dBub < 1e4) res = opU(res, vec2(dBub * sMin, 3.0));
    float tap = (uStatic == 1) ? 0.0 : abs(sin(t * 4.5)) * 0.045;
    float hand = sdSphere(q - vec3(-0.22, -0.34 + tap, 0.48), 0.11 * ps);
    res = opU(res, vec2(hand * sMin, 7.0));
  } else if (activity == 2) {
    vec3 bp = (q - vec3(0.0, -0.38, 0.56)) / ps;
    bp.yz = rot2(0.32) * bp.yz;
    vec3 pL = bp - vec3(-0.18, 0.0, 0.02); pL.xz = rot2(-0.28) * pL.xz;
    vec3 pR = bp - vec3( 0.18, 0.0, 0.02); pR.xz = rot2( 0.28) * pR.xz;
    float book = min(sdRoundBox(pL, vec3(0.17, 0.135, 0.02), 0.015),
                     sdRoundBox(pR, vec3(0.17, 0.135, 0.02), 0.015)) * ps;
    res = opU(res, vec2(book * sMin, 3.0));
    float hL = sdSphere(q - vec3(-0.35, -0.42, 0.56), 0.10 * ps);
    float flip = (uStatic == 1) ? 0.0 : max(0.0, sin(t * 2.8)) * 0.09;
    float hR = sdSphere(q - vec3( 0.35, -0.42 + flip, 0.56), 0.10 * ps);
    res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
  } else if (activity == 3) {
    vec3 np = (q - vec3(-0.30, -0.42, 0.54)) / ps;
    np.yz = rot2(0.22) * np.yz;
    float pad = sdRoundBox(np, vec3(0.19, 0.135, 0.022), 0.016) * ps;
    res = opU(res, vec2(pad * sMin, 3.0));
    vec3 sc = (uStatic == 1) ? vec3(0.0) : vec3(sin(t * 14.0) * 0.05, cos(t * 11.0) * 0.035, 0.0);
    vec3 pp = (q - (vec3(0.18, -0.30, 0.58) + sc)) / ps;
    pp.xy = rot2(-0.72) * pp.xy;
    float pencil = sdCapsule(pp, vec3(-0.23, 0.0, 0.0), vec3(0.23, 0.0, 0.0), 0.046) * ps;
    res = opU(res, vec2(pencil * sMin, 6.0));
    float hand = sdSphere(q - (vec3(0.26, -0.25, 0.56) + sc * 0.8), 0.10 * ps);
    res = opU(res, vec2(hand * sMin, 7.0));
  } else if (activity == 4) {
    float lift = (uStatic == 1) ? 0.04 : sin(t * 5.2) * 0.12;
    float hL = sdSphere(q - vec3(-0.74, 0.08 + lift, 0.18), 0.12 * ps);
    float hR = sdSphere(q - vec3( 0.74, 0.08 + lift, 0.18), 0.12 * ps);
    res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
  } else if (activity == 5) {
    vec3 tp = (q - vec3(0.46, 0.04, 0.44)) / ps;
    tp.xy = rot2(0.32 + ((uStatic == 1) ? 0.0 : sin(t * 2.6) * 0.25)) * tp.xy;
    float tube = sdRoundCone(tp, vec3(-0.18, 0.0, 0.0), vec3(0.28, 0.0, 0.0), 0.055, 0.095) * ps;
    float lens = sdEllipsoid(tp - vec3(0.29, 0.0, 0.0), vec3(0.03, 0.09, 0.09)) * ps;
    res = opU(res, vec2(tube * sMin, 5.0));
    res = opU(res, vec2(lens * sMin, 3.0));
    float hand = sdSphere(q - vec3(0.44, -0.10, 0.45), 0.105 * ps);
    res = opU(res, vec2(hand * sMin, 7.0));
  } else if (activity == 6) {
    vec3 wp = (q - vec3(0.66, 0.26, 0.22)) / ps;
    wp.xy = rot2((uStatic == 1) ? 0.18 : sin(t * 6.5) * 0.35) * wp.xy;
    float hand = sdSphere(wp - vec3(0.05, 0.08, 0.0), 0.125) * ps;
    res = opU(res, vec2(hand * sMin, 7.0));
  } else if (activity == 7) {
    vec3 sp = (q - vec3(0.56, 0.62 + ((uStatic == 1) ? 0.0 : sin(t * 4.2) * 0.03), 0.24)) / ps;
    float bub = sdRoundBox(sp, vec3(0.18, 0.10, 0.04), 0.09);
    float tail = sdSphere(sp - vec3(-0.12, -0.14, 0.0), 0.055);
    res = opU(res, vec2(smin(bub, tail, 0.05) * ps * sMin, 3.0));
    float gL = (uStatic == 1) ? 0.0 : max(0.0, sin(t * 5.8)) * 0.14;
    float gR = (uStatic == 1) ? 0.0 : max(0.0, -sin(t * 5.8)) * 0.14;
    float hL = sdSphere(q - vec3(-0.62, -0.22 + gL, 0.32), 0.11 * ps);
    float hR = sdSphere(q - vec3( 0.62, -0.22 + gR, 0.32), 0.11 * ps);
    res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
  } else if (activity == 8) {
    float sq = (uStatic == 1) ? 0.65 : (0.5 + 0.5 * sin(t * 3.8));
    float hx = mix(0.76, 0.58, sq);
    float hL = sdSphere(q - vec3(-hx, -0.05, 0.22), 0.12 * ps);
    float hR = sdSphere(q - vec3( hx, -0.05, 0.22), 0.12 * ps);
    res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
  }
  return res;
}
#endif

vec2 mapStateBadge(vec2 res, vec3 p, float t, int state, float propScale) {
  if (propScale <= 0.02) return res;
  float ps = clamp(propScale, 0.02, 1.2);
  if (state == 5) {
    vec3 sp = (p - vec3(0.68, 0.62 + ((uStatic == 1) ? 0.0 : sin(t * 3.0) * 0.04), 0.25)) / ps;
    sp.xz = rot2((uStatic == 1) ? 0.2 : t * 1.4) * sp.xz;
    float pulse = (uStatic == 1) ? 1.0 : (0.85 + 0.20 * sin(t * 3.6));
    sp /= pulse;
    float s1 = sdEllipsoid(sp, vec3(0.16, 0.048, 0.055));
    float s2 = sdEllipsoid(sp, vec3(0.048, 0.16, 0.055));
    float s3 = sdEllipsoid(sp, vec3(0.055, 0.055, 0.12));
    res = opU(res, vec2(smin(min(s1, s2), s3, 0.03) * pulse * ps, 8.0));
  } else if (state == 8) {
    vec3 dp = (p - vec3(0.66, 0.56 - ((uStatic == 1) ? 0.0 : abs(sin(t * 2.5)) * 0.07), 0.26)) / ps;
    float drop = sdRoundCone(dp, vec3(0.0, -0.06, 0.0), vec3(0.0, 0.14, 0.0), 0.095, 0.018) * ps;
    res = opU(res, vec2(drop, 9.0));
  } else if (state == 7) {
    vec3 zp = (p - vec3(0.64, 0.56 + ((uStatic == 1) ? 0.0 : sin(t * 1.4) * 0.05), 0.25)) / ps;
    float z1 = sdCapsule(zp, vec3(-0.09,  0.09, 0.0), vec3( 0.09,  0.09, 0.0), 0.028);
    float z2 = sdCapsule(zp, vec3( 0.09,  0.09, 0.0), vec3(-0.09, -0.09, 0.0), 0.028);
    float z3 = sdCapsule(zp, vec3(-0.09, -0.09, 0.0), vec3( 0.09, -0.09, 0.0), 0.028);
    res = opU(res, vec2(min(z1, min(z2, z3)) * ps, 10.0));
  }
  return res;
}

vec2 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float t = (uStatic == 1) ? 0.0 : ((uTime + uPhase) / max(uTempo, 0.5));

#if IS_QUAKER == 1
  vec2 res = vec2(sdQuakerBody(q) * sMin, 0.0);
  vec3 pq = q - vec3(0.0, 0.08, 0.0);

  vec3 wl = pq - vec3(-0.44, -0.43, -0.03);
  wl.xz = rot2(-rig.wingFwdL) * wl.xz;
  wl.xy = rot2(0.28 - rig.wingFlapL) * wl.xy;
  float dwL = sdEllipsoid(wl - vec3(-0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  vec3 wr = pq - vec3(0.44, -0.43, -0.03);
  wr.xz = rot2(rig.wingFwdR) * wr.xz;
  wr.xy = rot2(-0.28 + rig.wingFlapR) * wr.xy;
  float dwR = sdEllipsoid(wr - vec3(0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  res = opU(res, vec2(min(dwL, dwR), 7.0));

  vec3 el = pq - vec3(-0.38, -0.39, 0.06);
  el.xy = rot2(0.32) * el.xy;
  float depL = sdRoundBox(el, vec3(0.105, 0.036, 0.072), 0.024) * sMin;
  vec3 er = pq - vec3(0.38, -0.39, 0.06);
  er.xy = rot2(-0.32) * er.xy;
  float depR = sdRoundBox(er, vec3(0.105, 0.036, 0.072), 0.024) * sMin;
  res = opU(res, vec2(min(depL, depR), 4.0));

  vec3 bp = pq - vec3(0.0, -0.16, 0.47);
  float dBeak = sdRoundCone(bp, vec3(0.0, 0.048, -0.02), vec3(0.0, -0.082, 0.105), 0.090, 0.030) * sMin;
  res = opU(res, vec2(dBeak, 6.0));

  vec3 cp = pq - vec3(0.0, 0.41, 0.0);
  cp.yz = rot2(-0.14) * cp.yz;

  float saucer = sdEllipsoid(cp - vec3(0.0, 0.17, -0.02), vec3(0.55, 0.165, 0.49));
  float crest  = sdEllipsoid(cp - vec3(0.0, 0.22,  0.22), vec3(0.26, 0.12,  0.22));
  float crown  = smin(saucer, crest, 0.10);
  res = opU(res, vec2(crown * sMin, 3.0));

  float band = sdEllipsoid(cp - vec3(0.0, -0.015, 0.0), vec3(0.45, 0.092, 0.42));
  res = opU(res, vec2(band * sMin, 5.0));

  vec3 vp = cp - vec3(0.0, -0.095, 0.30);
  vp.yz = rot2(0.24) * vp.yz;
  float visor = sdEllipsoid(vp, vec3(0.30, 0.040, 0.185));
  res = opU(res, vec2(visor * sMin, 2.0));

  vec3 ap = cp - vec3(0.0, 0.055, 0.435);
  float ancStem = sdCapsule(ap, vec3(0.0, -0.055, 0.0), vec3(0.0, 0.055, 0.0), 0.017);
  float ancBar  = sdCapsule(ap, vec3(-0.044, 0.02, 0.0), vec3(0.044, 0.02, 0.0), 0.014);
  float ancArcL = sdCapsule(ap, vec3(0.0, -0.055, 0.0), vec3(-0.058, -0.022, -0.01), 0.016);
  float ancArcR = sdCapsule(ap, vec3(0.0, -0.055, 0.0), vec3( 0.058, -0.022, -0.01), 0.016);
  float cord    = sdCapsule(cp - vec3(0.0, -0.058, 0.41), vec3(-0.24, 0.018, -0.06), vec3(0.24, 0.018, -0.06), 0.017);
  float btnL    = sdSphere(cp - vec3(-0.25, -0.04, 0.35), 0.030);
  float btnR    = sdSphere(cp - vec3( 0.25, -0.04, 0.35), 0.030);
  float dBrass  = min(min(min(ancStem, ancBar), min(ancArcL, ancArcR)), min(cord, min(btnL, btnR)));
  res = opU(res, vec2(dBrass * sMin, 4.0));

  if (uMini == 0) {
    for (int k = min(uLoopZero, 0); k < 2; k++) {
      if (k >= uPropPasses) break;
      int st = (k == 0) ? uState : uPrevState;
      int ac = (k == 0) ? uActivity : uPrevActivity;
      float sc = (k == 0) ? uPropScaleIn : uPropScaleOut;
      res = mapActivityProps(res, q, sMin, t, st, ac, sc);
    }
  }
#else
  vec2 res = vec2(sdMongleBody(q, uShape) * sMin, 0.0);
  if (uMini == 0) {
    if (uRole == 0) {
      vec3 sp = q - vec3(-0.56, 0.54, 0.22);
      sp.yz = rot2(0.08) * sp.yz;
      sp.xz = rot2(-0.18) * sp.xz;
      float plate = sdEllipsoid(sp, vec3(0.185, 0.185, 0.068));
      res = opU(res, vec2(plate * sMin, 4.0));
    } else if (uRole == 1) {
      float topY = shapeCrownY(uShape);
      float sway = (uStatic == 1) ? 0.0 : sin(t * 3.0) * 0.04;
      vec3 tip = vec3(sway, topY + 0.27, 0.0);
      float stalk = sdCapsule(q, vec3(0.0, topY - 0.06, 0.0), tip, 0.032);
      float bulb  = sdSphere(q - tip, 0.115);
      res = opU(res, vec2(stalk * sMin, 5.0));
      res = opU(res, vec2(bulb * sMin, 6.0));
    }

    for (int k = min(uLoopZero, 0); k < 2; k++) {
      if (k >= uPropPasses) break;
      int st = (k == 0) ? uState : uPrevState;
      int ac = (k == 0) ? uActivity : uPrevActivity;
      float sc = (k == 0) ? uPropScaleIn : uPropScaleOut;
      res = mapActivityProps(res, q, sMin, t, st, ac, sc);
    }
  }
#endif

  if (uMini == 0) {
    for (int k = min(uLoopZero, 0); k < 2; k++) {
      if (k >= uBadgePasses) break;
      int st = (k == 0) ? uState : uPrevState;
      float sc = (k == 0) ? uBadgeScaleIn : uBadgeScaleOut;
      res = mapStateBadge(res, p, t, st, sc);
    }
  }

  return res;
}

struct FaceSample {
  float eyeMask;
  float eyeRingMask;
  float eyeGlint;
  float eyeRimAO;
  float blushMask;
  vec2  eyeLocal;
};

FaceSample sampleFace(vec3 q, vec3 norLocal, AnimRig rig) {
  FaceSample f;
  f.eyeMask = 0.0;
  f.eyeRingMask = 0.0;
  f.eyeGlint = 0.0;
  f.eyeRimAO = 0.0;
  f.blushMask = 0.0;
  f.eyeLocal = vec2(0.0);

  if (q.z < 0.08 || norLocal.z < 0.14) return f;
  float frontFade = smoothstep(0.14, 0.34, norLocal.z);

#if IS_QUAKER == 1
  vec3 pq = q - vec3(0.0, 0.08, 0.0);
  vec2 ep = pq.xy - vec2(0.0, -0.015) - rig.eyeShift * 0.55;
  vec2 eL = ep - vec2(-0.185, 0.0);
  vec2 eR = ep - vec2( 0.185, 0.0);
  vec2 eLb = vec2(eL.x, eL.y / max(rig.eyeBlink, 0.10));
  vec2 eRb = vec2(eR.x, eR.y / max(rig.eyeBlink, 0.10));
  float dRing = min(length(eLb), length(eRb)) - 0.112;
  float dPupil = min(length(eLb), length(eRb)) - 0.090;

  if (uState == 5 || uState == 6) {
    float aL = abs(eL.y - (0.045 - 6.5 * eL.x * eL.x));
    float aR = abs(eR.y - (0.045 - 6.5 * eR.x * eR.x));
    float dArc = min(max(aL, abs(eL.x) - 0.088), max(aR, abs(eR.x) - 0.088)) - 0.022;
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.010, dArc)) * frontFade;
  } else if (uState == 7) {
    float dSl = min(sdSeg2(eL, vec2(-0.08,0.0), vec2(0.08,0.0)), sdSeg2(eR, vec2(-0.08,0.0), vec2(0.08,0.0))) - 0.022;
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.010, dSl)) * frontFade;
  } else if (uState == 8) {
    float xL = min(sdSeg2(eL, vec2(-0.06,-0.06), vec2(0.06,0.06)), sdSeg2(eL, vec2(-0.06,0.06), vec2(0.06,-0.06)));
    float xR = min(sdSeg2(eR, vec2(-0.06,-0.06), vec2(0.06,0.06)), sdSeg2(eR, vec2(-0.06,0.06), vec2(0.06,-0.06)));
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.010, min(xL, xR) - 0.020)) * frontFade;
  } else {
    f.eyeRingMask = (1.0 - smoothstep(-0.008, 0.008, dRing)) * frontFade;
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.008, dPupil)) * frontFade;
    f.eyeRimAO = (1.0 - smoothstep(0.0, 0.050, max(dRing, 0.0))) * frontFade;
    vec2 nearE = (length(eLb) < length(eRb)) ? eLb : eRb;
    f.eyeLocal = nearE / 0.090;
    float g1 = 1.0 - smoothstep(0.024, 0.034, length(nearE - vec2(-0.028, 0.028)));
    float g2 = (1.0 - smoothstep(0.012, 0.019, length(nearE - vec2(0.028, -0.026)))) * 0.72;
    f.eyeGlint = clamp(g1 + g2, 0.0, 1.0) * f.eyeMask;
  }

  if (uQuaker != 2 && uState != 7 && uState != 9) {
    float bL = length((pq.xy - vec2(-0.29, -0.18)) / vec2(0.095, 0.058));
    float bR = length((pq.xy - vec2( 0.29, -0.18)) / vec2(0.095, 0.058));
    f.blushMask = (1.0 - smoothstep(0.30, 1.0, min(bL, bR))) * 0.48 * frontFade;
  }
  return f;
#else
  // 일반 몽글 — 미니멀 눈만 적용 (레퍼런스 플러시 스타일)
  float eyeY = (uShape == 4) ? -0.10 : (uShape == 9 ? -0.04 : 0.01);
  vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift;
  float sep = 0.182;
  vec2 eL = ep - vec2(-sep, 0.0);
  vec2 eR = ep - vec2( sep, 0.0);

  if (uState == 5 || uState == 6) {
    float aL = abs(eL.y - (0.048 - 5.6 * eL.x * eL.x));
    float aR = abs(eR.y - (0.048 - 5.6 * eR.x * eR.x));
    float dArc = min(max(aL, abs(eL.x) - 0.090), max(aR, abs(eR.x) - 0.090)) - 0.025;
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.010, dArc)) * frontFade;
  } else if (uState == 7) {
    float dSl = min(sdSeg2(eL, vec2(-0.082,0.0), vec2(0.082,0.0)), sdSeg2(eR, vec2(-0.082,0.0), vec2(0.082,0.0))) - 0.025;
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.010, dSl)) * frontFade;
  } else if (uState == 8) {
    float xL = min(sdSeg2(eL, vec2(-0.065,-0.065), vec2(0.065,0.065)), sdSeg2(eL, vec2(-0.065,0.065), vec2(0.065,-0.065)));
    float xR = min(sdSeg2(eR, vec2(-0.065,-0.065), vec2(0.065,0.065)), sdSeg2(eR, vec2(-0.065,0.065), vec2(0.065,-0.065)));
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.010, min(xL, xR) - 0.023)) * frontFade;
  } else if (uState == 9) {
    // fresh: 작은 점눈
    float dDot = min(length(eL), length(eR)) - 0.052;
    f.eyeMask = (1.0 - smoothstep(-0.008, 0.009, dDot)) * frontFade;
  } else {
    float wL = 0.078, hL = 0.128;
    float wR = 0.078, hR = 0.128;
    if (uState == 2) { wL = 0.094; hL = 0.104; wR = 0.094; hR = 0.104; }
    if (uState == 3) { wL = 0.074; hL = 0.080; wR = 0.106; hR = 0.114; }
    if (uState == 4) { wL = 0.096; hL = 0.106; wR = 0.096; hR = 0.106; }
    if (uState == 1) { hL *= 0.92; hR *= 0.92; }
    hL = max(0.018, hL * rig.eyeBlink);
    hR = max(0.018, hR * rig.eyeBlink);

    float dL = sdRoundedBox2(eL, vec2(wL, hL), min(wL, hL) * 0.96);
    float dR = sdRoundedBox2(eR, vec2(wR, hR), min(wR, hR) * 0.96);
    float dEye = min(dL, dR);

    f.eyeMask = (1.0 - smoothstep(-0.008, 0.009, dEye)) * frontFade;
    f.eyeRimAO = (1.0 - smoothstep(0.0, 0.052, max(dEye, 0.0))) * frontFade;

    vec2 nearE = (dL < dR) ? (eL / vec2(wL, hL)) : (eR / vec2(wR, hR));
    f.eyeLocal = nearE;

    if (uState == 4) {
      float g = 1.0 - smoothstep(0.20, 0.36, length(nearE - vec2(-0.28, 0.30)));
      f.eyeGlint = g * f.eyeMask;
    }
  }

  return f;
#endif
}

vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0005)), vec3(2.2)); }

vec3 shadePlush(vec3 p, vec3 q, vec3 N, vec3 V, vec3 baseColSRGB, float ao, AnimRig rig, bool isWing) {
  vec3 baseCol = toLinear(baseColSRGB);
  float fAmt = 0.28 * clamp(uFuzz, 0.0, 1.5);
  vec3 fp = q * 38.0;
  float n0 = noise3(fp);
  vec3 fGrad = vec3(
    noise3(fp + vec3(0.18, 0.0, 0.0)) - n0,
    noise3(fp + vec3(0.0, 0.18, 0.0)) - n0,
    noise3(fp + vec3(0.0, 0.0, 0.18)) - n0
  );
  float fineGrain = noise3(q * 110.0) - 0.5;
  vec3 Nf = normalize(N + fGrad * (2.2 * fAmt));

  vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
  vec3 L2 = normalize(vec3( 0.72,-0.22, 0.52));
  vec3 L3 = normalize(vec3( 0.48, 0.70,-0.80));

  float diff1 = clamp((dot(Nf, L1) + 0.36) / 1.36, 0.0, 1.0);
  float diff2 = clamp((dot(Nf, L2) + 0.30) / 1.30, 0.0, 1.0);

  vec3 deepCol = pow(max(baseCol, vec3(0.002)), vec3(1.38)) * 0.14;
  vec3 hiCol   = baseCol * 1.18 + vec3(0.035);

  vec3 col = mix(deepCol, hiCol, pow(diff1, 1.08));
  col += baseCol * diff2 * 0.16;

  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float velvet = pow(1.0 - ndv, 2.5);
  float rimBack = pow(clamp(dot(N, L3) * 0.5 + 0.5, 0.0, 1.0), 1.8) * velvet;
  vec3 sheenCol = mix(baseCol, vec3(1.0), 0.28);
  col += sheenCol * (velvet * 0.24 + rimBack * 0.44) * (0.60 + 0.40 * clamp(uFuzz, 0.0, 1.5));

  col *= (1.0 + fineGrain * 0.14 * clamp(uFuzz, 0.0, 1.5));

  if (rig.floorGlow > 0.01) {
    float downFace = clamp(-N.y * 0.65 + 0.35, 0.0, 1.0);
    col += vec3(0.06, 0.72, 0.92) * downFace * rig.floorGlow * 0.28;
  }

  if (uLightBg == 1) {
    col += vec3(0.04) * clamp(-N.y, 0.0, 1.0);
  }

  col *= mix(0.45, 1.0, ao);
  if (isWing) col *= 0.86;
  return col;
}

vec3 shadeSolidMat(int matId, vec3 p, vec3 q, vec3 N, vec3 V, float ao) {
  vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
  vec3 L3 = normalize(vec3( 0.48, 0.70,-0.80));
  vec3 H1 = normalize(L1 + V);
  float ndl = max(dot(N, L1), 0.0);
  float wrap = clamp((dot(N, L1) + 0.32) / 1.32, 0.0, 1.0);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  if (matId == 2) {
    vec3 base = toLinear(vec3(0.11, 0.13, 0.20));
    float spec = pow(max(dot(N, H1), 0.0), 46.0);
    return (base * (0.35 + 0.95 * wrap) + vec3(0.75, 0.82, 1.0) * spec * 0.42 + vec3(0.10, 0.14, 0.24) * fres * 0.35) * ao;
  } else if (matId == 3) {
    vec3 base = toLinear(vec3(0.94, 0.93, 0.90));
    float spec = pow(max(dot(N, H1), 0.0), 16.0);
    return (base * (0.30 + 0.78 * wrap) + vec3(1.0) * spec * 0.10 + vec3(0.75, 0.80, 0.90) * fres * 0.15) * ao;
  } else if (matId == 4) {
    vec3 gold = toLinear(vec3(0.95, 0.72, 0.26));
    vec3 darkGold = toLinear(vec3(0.38, 0.24, 0.06));
    float spec = pow(max(dot(N, H1), 0.0), 32.0);
    float rim = pow(max(dot(N, L3), 0.0), 3.0);
    vec3 col = mix(darkGold, gold, 0.22 + 0.88 * wrap) + vec3(1.0, 0.88, 0.56) * spec * 0.85 + gold * rim * 0.40;
#if IS_QUAKER == 0
    if (uRole == 0) {
      vec3 sp = q - vec3(-0.56, 0.54, 0.22);
      sp.yz = rot2(0.08) * sp.yz;
      sp.xz = rot2(-0.18) * sp.xz;
      if (sp.z > 0.02) {
        float dStar = sdStar5_2D(vec2(sp.x, -sp.y), 0.132, 0.45);
        float sm = 1.0 - smoothstep(-0.008, 0.008, dStar);
        col = mix(col, vec3(0.012, 0.010, 0.018), sm * 0.96);
      }
    }
#endif
    return col * ao;
  } else if (matId == 5) {
    vec3 base = toLinear(vec3(0.16, 0.20, 0.30));
    float spec = pow(max(dot(N, H1), 0.0), 22.0);
    return (base * (0.32 + 0.82 * wrap) + vec3(0.45, 0.54, 0.72) * spec * 0.24 + vec3(0.15, 0.22, 0.38) * fres * 0.25) * ao;
  } else if (matId == 6) {
    vec3 base = toLinear((IS_QUAKER == 1) ? vec3(0.97, 0.67, 0.30) : vec3(0.99, 0.84, 0.32));
    float spec = pow(max(dot(N, H1), 0.0), 28.0);
    return (base * (0.30 + 0.82 * wrap) + vec3(1.0, 0.94, 0.80) * spec * 0.40 + vec3(0.95, 0.80, 0.45) * fres * 0.20) * ao;
  } else if (matId == 8) {
    vec3 base = toLinear(vec3(0.18, 0.92, 0.52));
    return base * (0.65 + 0.55 * ndl) + vec3(0.55, 1.0, 0.75) * (fres * 0.55 + 0.20);
  } else if (matId == 9) {
    vec3 base = toLinear(vec3(0.99, 0.60, 0.14));
    float spec = pow(max(dot(N, H1), 0.0), 40.0);
    return base * (0.42 + 0.72 * wrap) + vec3(1.0, 0.92, 0.72) * spec * 0.85 + vec3(1.0, 0.75, 0.30) * fres * 0.30;
  } else {
    vec3 base = toLinear(vec3(0.60, 0.65, 0.76));
    return base * (0.45 + 0.65 * wrap) + vec3(0.75, 0.82, 0.95) * fres * 0.22;
  }
}

vec3 plushColorAt(vec3 q, bool isWing) {
  vec3 col = uBaseCol;
#if IS_QUAKER == 1
  // 진급 사령관 3종 — Fleet Pastel 팔레트
  if (uQuaker == 1) {
    col = isWing ? mix(uBaseCol, vec3(0.32, 0.52, 0.34), 0.28) : uBaseCol;
  } else if (uQuaker == 2) {
    col = isWing ? vec3(0.92, 0.89, 0.88) : vec3(0.95, 0.93, 0.92);
  } else {
    col = isWing ? mix(uBaseCol, vec3(0.32, 0.52, 0.72), 0.26) : uBaseCol;
  }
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

  if (uState == 6 || uState == 7) {
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, vec3(lum * 0.78 + 0.14), 0.48);
  } else if (uState == 9) {
    col = mix(col, vec3(0.86, 0.88, 0.92), 0.42);
  }
  return col;
}

void main() {
  vec2 uv = (vUv - 0.5) * 2.0;

  float camDist = 3.12;
  vec3 ro = vec3(0.0, 0.05, camDist);
  vec3 rd = normalize(vec3(uv * 0.90, -2.55));

  mat2 rP = rot2(uPitch);
  mat2 rY = rot2(uYaw);
  ro.yz = rP * ro.yz; rd.yz = rP * rd.yz;
  ro.xz = rY * ro.xz; rd.xz = rY * rd.xz;

  AnimRig rig = unpackAnimRig();

  vec3 floorCol = vec3(0.0);
  float floorAlpha = 0.0;
  if (rd.y < -0.001 && uMini == 0) {
    float tf = (-0.80 - ro.y) / rd.y;
    if (tf > 0.0 && tf < 10.0) {
      vec3 fp = ro + rd * tf;
      float shR = length((fp.xz - vec2(rig.offset.x, 0.0)) / vec2(0.68, 0.58));
      float sh = exp(-shR * shR * 2.6) * (0.36 - clamp(rig.offset.y, 0.0, 0.3) * 0.75);
      vec3 shCol = (uLightBg == 1) ? vec3(0.16, 0.18, 0.25) : vec3(0.0, 0.0, 0.02);
      floorCol = shCol;
      floorAlpha = clamp(sh * (uLightBg == 1 ? 0.38 : 0.55), 0.0, 0.55);

      if (rig.floorGlow > 0.01) {
        vec2 gp = (fp.xz - vec2(rig.floorShiftX, 0.0)) / vec2(0.76 * rig.floorScale, 0.42 * rig.floorScale);
        float g = exp(-dot(gp, gp) * 2.2) * rig.floorGlow;
        vec3 aurora = vec3(0.24, 0.88, 0.98);
        floorCol = mix(floorCol, aurora, clamp(g * 1.15, 0.0, 1.0));
        floorAlpha = max(floorAlpha, clamp(g * 0.88, 0.0, 0.90));
      }
    }
  }

  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.48 * 1.48;
  float disc = b * b - c;
  if (disc < 0.0) {
    fragColor = vec4(floorCol, floorAlpha);
    return;
  }
  float tStart = max(0.0, -b - sqrt(disc));
  float tEnd   = -b + sqrt(disc);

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

    vec2 h = mapScene(evalP, rig);

    if (phase == 0) {
      if (h.y == 0.0 || h.y == 7.0) {
        if (h.x < minPlushD) {
          minPlushD = h.x;
          minPlushT = t;
        }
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

  vec3 coreCol = vec3(0.0);
  float coreAlpha = 0.0;
  float grazeMask = 1.0;

  if (hitMat >= 0.0) {
    vec3 p = hitP;
    vec3 q = toLocal(p, rig);
    vec3 V = -rd;
    float ao = clamp(1.0 - 2.1 * aoOcc, 0.25, 1.0);
    int mId = int(hitMat + 0.5);

    if (mId == 0 || mId == 7) {
      bool isWing = (mId == 7);
      vec3 pCol = plushColorAt(q, isWing);

      grazeMask = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.6) * 0.75;

      FaceSample face;
      face.eyeMask = 0.0; face.eyeRingMask = 0.0; face.eyeGlint = 0.0;
      face.eyeRimAO = 0.0; face.blushMask = 0.0; face.eyeLocal = vec2(0.0);

      if (!isWing) {
        vec3 nLoc = N;
        nLoc.xz = rot2(-rig.yawAdd) * nLoc.xz;
        nLoc.yz = rot2(-rig.pitchAdd) * nLoc.yz;
        nLoc.xy = rot2(-rig.roll) * nLoc.xy;
        face = sampleFace(q, normalize(nLoc), rig);
      }

      grazeMask *= (1.0 - clamp(face.eyeMask + face.eyeRingMask, 0.0, 1.0));

      if (face.blushMask > 0.001) {
        vec3 blushCol = vec3(0.95, 0.56, 0.64);
        pCol = mix(pCol, blushCol, face.blushMask);
      }
      if (face.eyeRingMask > 0.001) {
        pCol = mix(pCol, vec3(0.97, 0.97, 0.95), face.eyeRingMask);
      }

      float eyeAO = ao * (1.0 - face.eyeRimAO * 0.42);
      coreCol = shadePlush(p, q, N, V, pCol, eyeAO, rig, isWing);

      if (face.eyeMask > 0.001) {
        vec3 eyeN = normalize(N + vec3(face.eyeLocal * 0.24, 0.15));
        vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
        vec3 H1 = normalize(L1 + V);
        vec3 eyeBase = (IS_QUAKER == 1 && uQuaker == 2)
          ? toLinear(vec3(0.76, 0.30, 0.34))
          : (uState == 9 ? toLinear(vec3(0.38, 0.40, 0.48)) : vec3(0.011, 0.009, 0.024));
        float eyeSpec = pow(max(dot(eyeN, H1), 0.0), (IS_QUAKER == 1) ? 52.0 : 28.0);
        float eyeWrap = clamp((dot(eyeN, L1) + 0.45) / 1.45, 0.0, 1.0);
        vec3 eyeCol = eyeBase * (0.55 + 0.55 * eyeWrap) + vec3(0.45, 0.52, 0.72) * eyeSpec * ((IS_QUAKER == 1) ? 0.32 : 0.06);
        eyeCol = mix(eyeCol, vec3(1.05, 1.05, 1.08), face.eyeGlint);
        coreCol = mix(coreCol, eyeCol, face.eyeMask);
      }
    } else {
      grazeMask = 0.0;
      coreCol = shadeSolidMat(mId, p, q, N, V, ao);
    }
    coreAlpha = 1.0;
  }

  float furLen = 0.084 * clamp(uFuzz, 0.0, 1.5);
  vec3 furAccum = vec3(0.0);
  float furAlpha = 0.0;

  if (furLen > 0.004 && minPlushD < furLen && grazeMask > 0.02) {
    vec3 pNear = ro + rd * minPlushT;
    vec3 gN = vec3(0.0);
    vec3 gNLoc = vec3(0.0, 0.0, 1.0);
    vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
    vec3 L3 = normalize(vec3( 0.48, 0.70,-0.80));
    float jitter = hash12(gl_FragCoord.xy + uFragOffset);
    float span = (hitMat >= 0.0) ? min(0.09, furLen * 1.25) : 0.26;
    float t0 = (hitMat >= 0.0) ? max(tStart, tHit - span) : max(tStart, minPlushT - span * 0.5);
    float t1 = (hitMat >= 0.0) ? tHit : min(tEnd, minPlushT + span * 0.5);
    float dt = (t1 - t0) / 8.0;

    // 단일 sdPlushOnly 호출 루프: 0..3=그라디언트, 4..11=털 샘플링
    int furMax = 12 + min(uLoopZero, 0);
    for (int fIdx = 0; fIdx < 12; fIdx++) {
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
          gNLoc = gN;
          gNLoc.xz = rot2(-rig.yawAdd) * gNLoc.xz;
          gNLoc.yz = rot2(-rig.pitchAdd) * gNLoc.yz;
          gNLoc.xy = rot2(-rig.roll) * gNLoc.xy;
          gNLoc = normalize(gNLoc);
        }
      } else if (dp > 0.0 && dp < furLen) {
        vec3 qs = toLocal(evalF, rig);
        vec3 qSurf = qs - gNLoc * dp;
        float clump = smoothstep(0.18, 0.82, noise3(qSurf * 22.0));
        float strand = smoothstep(0.24, 0.84, noise3(qSurf * 82.0) * 0.65 + noise3(qSurf * 155.0) * 0.35);
        float tipLen = furLen * (0.22 + 0.78 * mix(strand, clump, 0.28));
        float h = dp / max(tipLen, 0.001);
        if (h < 1.0) {
          float dens = (1.0 - smoothstep(0.08, 1.0, h)) * (0.36 + 0.32 * clamp(uFuzz, 0.0, 1.5)) * grazeMask;
          vec3 bCol = toLinear(plushColorAt(qSurf, false));
          float d1 = clamp((dot(gN, L1) + 0.36) / 1.36, 0.0, 1.0);
          float backRim = pow(clamp(dot(gN, L3) * 0.5 + 0.5, 0.0, 1.0), 1.6);
          vec3 rootCol = pow(max(bCol, vec3(0.002)), vec3(1.35)) * 0.22;
          vec3 tipCol  = bCol * 1.15 + mix(bCol, vec3(1.0), 0.35) * (0.14 + backRim * 0.26);
          vec3 hairCol = mix(rootCol, tipCol, 0.22 + 0.78 * d1 * (0.55 + 0.45 * h));
          if (rig.floorGlow > 0.01) {
            hairCol += vec3(0.06, 0.72, 0.92) * clamp(-gN.y, 0.0, 1.0) * rig.floorGlow * 0.28;
          }
          float a = dens * (1.0 - furAlpha);
          furAccum += hairCol * a;
          furAlpha += a;
          if (furAlpha > 0.94) break;
        }
      }
    }
  }

  vec3 combinedPre = furAccum + coreCol * coreAlpha * (1.0 - furAlpha);
  float combinedA  = furAlpha + coreAlpha * (1.0 - furAlpha);

  if (uState == 9) {
    combinedPre *= 0.56;
    combinedA *= 0.56;
  }

  vec3 floorLin = toLinear(floorCol);
  vec3 outPre = combinedPre + floorLin * floorAlpha * (1.0 - combinedA);
  float outA  = combinedA + floorAlpha * (1.0 - combinedA);

  vec3 outRgb = (outA > 0.001) ? (outPre / outA) : vec3(0.0);
  outRgb = (outRgb * (2.51 * outRgb + 0.03)) / (outRgb * (2.43 * outRgb + 0.59) + 0.14);
  outRgb = pow(clamp(outRgb, 0.0, 1.0), vec3(1.0 / 2.2));

  fragColor = vec4(outRgb, clamp(outA, 0.0, 1.0));
}
`;
}
