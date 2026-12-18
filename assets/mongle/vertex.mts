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
