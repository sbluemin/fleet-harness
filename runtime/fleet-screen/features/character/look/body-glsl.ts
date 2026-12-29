/**
 * 작은 아바타와 걸어 다니는 3D 몸이 함께 쓰는 생김새. 여기를 고치면 채팅, 바탕화면, 월드, 휴대폰이 함께 바뀐다.
 * 두 곳의 값이 일부러 다른 것은 `surface-values.ts`에 나란히 있다.
 */
export const OP_UNION_GLSL = `vec2 opU(vec2 a, vec2 b) { return a.x < b.x ? a : b; }`;

export const TO_LINEAR_GLSL = `vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0005)), vec3(2.2)); }`;

/** 퀘이커의 머리, 볼, 가슴. */
export const QUAKER_BODY_GLSL = /* glsl */ `float sdQuakerBody(vec3 p) {
  vec3 pq = p - vec3(0.0, 0.08, 0.0);
  float head = sdSphere(pq - vec3(0.0, -0.05, 0.0), 0.50);
  float chL  = sdSphere(pq - vec3(-0.22, -0.21, 0.13), 0.27);
  float chR  = sdSphere(pq - vec3( 0.22, -0.21, 0.13), 0.27);
  float bust = sdEllipsoid(pq - vec3(0.0, -0.54, -0.03), vec3(0.42, 0.32, 0.36));
  float d = smin(head, smin(chL, chR, 0.16), 0.18);
  d = smin(d, bust, 0.16);
  return d;
}`;

/** 퀘이커의 털 색. `col`, `q`, `isWing`이 있는 자리에 넣는다. */
export const QUAKER_COAT_GLSL = /* glsl */ `  if (uQuaker == 1) col = isWing ? mix(uBaseCol, vec3(0.32, 0.52, 0.34), 0.28) : uBaseCol;
  else if (uQuaker == 2) col = isWing ? vec3(0.92, 0.89, 0.88) : vec3(0.95, 0.93, 0.92);
  else col = isWing ? mix(uBaseCol, vec3(0.32, 0.52, 0.72), 0.26) : uBaseCol;

  vec3 pq = q - vec3(0.0, 0.08, 0.0);
  float bibFace = 1.0 - smoothstep(0.26, 0.40, length((pq.xy - vec2(0.0, -0.23)) / vec2(0.90, 0.60)));
  float bibChest = 1.0 - smoothstep(0.25, 0.37, length((pq.xy - vec2(0.0, -0.55)) / vec2(0.84, 0.78)));
  float bibMask = max(bibFace, bibChest) * smoothstep(0.05, 0.26, pq.z);
  vec3 bibCol = (uQuaker == 2) ? vec3(0.99, 0.98, 0.97) : mix(col, vec3(0.96, 0.96, 0.94), 0.78);
  if (!isWing) col = mix(col, bibCol, bibMask);
`;

/** 생각 풍선 하나가 부풀었다 사라지는 크기. */
export const THOUGHT_BUBBLE_GLSL = /* glsl */ `float thoughtBubbleScale(float cyc, float inA, float inB, float outA, float outB, float bounceAmp) {
  if (cyc < inA || cyc > outB) return 0.0;
  float popIn = smoothstep(inA, inB, cyc);
  float elastic = popIn + sin(popIn * 3.1415926) * bounceAmp * (1.0 - smoothstep(inB, inB + 0.09, cyc));
  float shrinkOut = 1.0 - smoothstep(outA, outB, cyc);
  return max(0.0, elastic * shrinkOut);
}`;

/** 웃는 눈(^)과 감은 눈(-). */
export const FACE_ARCS_GLSL = /* glsl */ `float sdHappyEyeArc(vec2 p) {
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
}`;

/** 유니폼에 담아 보낸 자세를 푼다. */
export const ADMIRAL_POSE_GLSL = /* glsl */ `struct AnimRig {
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
}`;

/** 자세를 거꾸로 풀어 몸에 붙은 좌표로 옮긴다. */
export const POSE_SPACE_GLSL = /* glsl */ `vec3 toPoseDir(vec3 q, AnimRig rig) {
  q.xz = rot2(-rig.yawAdd) * q.xz;
  // roll을 pitch 이전에 적용해 수평 슈퍼맨 비행 중 360° 에일러론 배럴롤이 진행 축(+Z) 기준으로 회전하도록 정렬
  q.xy = rot2(-rig.roll) * q.xy;
  q.yz = rot2(rig.pitchAdd) * q.yz;
  return q;
}

vec3 toLocal(vec3 p, AnimRig rig) {
  return toPoseDir(p - rig.offset, rig) / rig.scale;
}`;

/** 별빛 제독의 털 색. `col`과 `q`가 있는 자리에 넣는다. */
export const ADMIRAL_COAT_GLSL = /* glsl */ `  float tipBright = smoothstep(0.30, 0.74, length(q.xy));
  col = mix(col, mix(col, vec3(1.0, 0.98, 0.78), 0.35), tipBright * 0.50);
`;

export const CAPE_DRAPE_GLSL = /* glsl */ `struct CapeDrape {
  float u;
  float speed;
  float billow;
  float hemY;
  float halfW;
};`;

/** 기본 자세 위에 얹는 팔다리 손질. 각 조각은 끝점(`armLTip`, `armRTip`, `legLTip`·`legRTip`)을 옮긴다. */
export interface StarGestures {
  readonly leftArm: string;
  readonly rightArm: string;
  readonly legs: string;
}

const NO_GESTURES: StarGestures = { leftArm: "", rightArm: "", legs: "" };

/** 별빛 제독의 몸통. 팔을 들고 달리고 나는 기본 자세까지 여기서 그린다. */
export function admiralStarGlsl(gestures: StarGestures = NO_GESTURES): string {
  return /* glsl */ `float sdMarioStar(vec3 q, AnimRig rig) {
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
${gestures.leftArm}  float armL = sdRoundCone(sp, armLStart, armLTip, 0.245, 0.152);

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
${gestures.rightArm}  float armR = sdRoundCone(sp, armRStart, armRTip, 0.245, 0.152);

  // 4~5) 하단 좌우 별 다리: 기본 5각 대칭 ↔ 질주 교차 발구름 ↔ 낚시 입질 버팀 ↔ 슈퍼맨 비행 다리
  vec3 legLTip = vec3(-0.35, -0.47, 0.0);
  vec3 legRTip = vec3( 0.35, -0.47, 0.0);
  if (abs(rig.legStride) > 0.001) {
    legLTip += vec3(0.0, max(0.0, rig.legStride) * 0.08, rig.legStride * 0.16);
    legRTip += vec3(0.0, max(0.0, -rig.legStride) * 0.08, -rig.legStride * 0.16);
  }
${gestures.legs}  legLTip = mix(legLTip, vec3(-0.19, -0.58, -0.04), sm);
  legRTip = mix(legRTip, vec3( 0.19, -0.58, -0.04), sm);
  float legL = sdRoundCone(sp, vec3(-0.08, -0.10, 0.0), legLTip, 0.245, 0.158);
  float legR = sdRoundCone(sp, vec3( 0.08, -0.10, 0.0), legRTip, 0.245, 0.158);

  float d = smin(core, topPt, 0.23);
  d = smin(d, armL, 0.23);
  d = smin(d, armR, 0.23);
  d = smin(d, legL, 0.22);
  d = smin(d, legR, 0.22);
  return d;
}`;
}
