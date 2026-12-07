import {
  DEFAULT_AVATAR_FUZZ,
  MAX_AVATAR_FUZZ,
  MIN_AVATAR_FUZZ,
  type MongleActivity,
  type MongleRole,
  type MongleShape,
  type MongleState,
  type QuakerMorph,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import {
  MONGLE_ACTIVITY_CODE as ACTIVITY_CODE,
  MONGLE_BODY_GLSL,
  MONGLE_ROLE_CODE as ROLE_CODE,
  MONGLE_SDF_MATH_GLSL,
  MONGLE_SHAPE_CODE as SHAPE_CODE,
  MONGLE_STATE_CODE as STATE_CODE,
  PLUSH_VIVID_TONES,
  QUAKER_MORPH_CODE as QUAKER_CODE,
  QUAKER_PASTEL_TONES,
  type MongleRgb as Rgb,
} from "./mongle-3d-glsl.js";

/**
 * 3D 플러시 아바타 공용 WebGL2 렌더러.
 *
 * 일반 몽글(1–15)은 사령관에게 Plush Vivid, 지휘관·구성원에게 Fleet Pastel 팔레트를 역할에 따라 자동 적용하고
 * 미니멀 눈으로 그리며, 진급 퀘이커 사령관(토리·보리·도리)은 Fleet Pastel 팔레트 + 제독 모자·견장·날개짓을
 * 하나의 공유 오프스크린 WebGL2 컨텍스트로 렌더링해 각 아바타 캔버스에 복사한다. 한 프레임에 그릴 모습은 아틀라스에
 * 모아 그리고(같은 모습은 한 번만) 묶음마다 스냅숏 한 번으로 나눠 붙이며, 그릴 것이 없으면 루프를 재운다.
 * 뷰포트 밖(IntersectionObserver)·숨은 탭·OS 감속 모션을 존중하고, 가벼운 모션(`data-state-motion="stepped"`, 비포커스
 * 감속 포함)에서는 그리기 예산을 나눈다 — 작업 중·사람 호출 아바타는 활동별 모션을 초당 30번, 살아 있는 자리의 나머지는
 * 숨쉬기를 초당 10번 안팎으로 그리고, 대화 기록 표식은 세운다. 목록에 아바타가 수십 개 서 있어도 GPU 비용을 낮게 유지한다.
 */

const MAX_GL_SIZE = 320;
/**
 * 그리기 박자. `gate` 는 rAF 가 이어질 때 그릴지 고르는 최소 간격, `period` 는 타이머로 재울 때 깨울 목표 간격이다.
 * 가벼운 모션 등급은 gate 를 목표(30·10fps)보다 몇 ms 짧게 잡아 60·120Hz rAF 의 2·4번째(6·12번째) 프레임에 정확히 그리게 하고 —
 * 딱 맞추면 타임스탬프 흔들림으로 한 프레임씩 밀려 20fps·8fps 로 떨어진다 — 타이머로 깬 프레임은 목표 시각에 닿은 것으로
 * 본다(`anchored`). Chrome 은 쉬던 컴포지터에 rAF 를 청하면 지난 vsync 타임스탬프로 곧바로 부르므로, 타임스탬프만 보면 깬
 * 프레임이 늘 헛걸음한다. 부드러운 모드의 작은 대기 아바타는 예전 박자(타임스탬프가 34ms 를 넘긴 첫 프레임)를 그대로 지킨다.
 */
interface FramePacing {
  readonly gate: number;
  readonly period: number;
  readonly anchored: boolean;
}

const EVERY_FRAME: FramePacing = { gate: 0, period: 0, anchored: false };
const STEPPED_ACTIVE_PACING: FramePacing = { gate: 1000 / 30 - 4, period: 1000 / 30, anchored: true };
const STEPPED_IDLE_PACING: FramePacing = { gate: 100 - 4, period: 100, anchored: true };
const SMALL_IDLE_PACING: FramePacing = { gate: 34, period: 34, anchored: false };
const POSE_TRANSITION_MS = 380;

/** 일반 몽글 지휘관·구성원(1–15) 및 진급 퀘이커(토리·보리·도리) — Fleet Pastel 팔레트. */
const FLEET_PASTEL_TONES: Readonly<Record<IdentityTone, Rgb>> = {
  crimson:  [0.89, 0.60, 0.57],
  amber:    [0.94, 0.78, 0.55],
  moss:     [0.67, 0.84, 0.61],
  teal:     [0.58, 0.84, 0.81],
  cerulean: [0.58, 0.78, 0.93],
  indigo:   [0.68, 0.69, 0.92],
  plum:     [0.84, 0.68, 0.87],
  rose:     [0.92, 0.66, 0.76],
};

const CALLING_STATES: ReadonlySet<MongleState> = new Set(["awaiting", "decision", "review", "error"]);

const VERT_SRC = `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = P[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

/**
 * 프래그먼트 셰이더 변형 생성기 (`IS_QUAKER`: 0=일반 몽글, 1=진급 퀘이커).
 *
 * Windows ANGLE(Direct3D11/FXC)는 모든 헬퍼 함수를 인라인 전개하고 소형 고정 루프를 풀어 쓰므로,
 * `mapScene`·`sdPlushOnly` 호출을 단일 비전개 루프로 통합하고 전처리기로 미사용 분기를 제거하며
 * 균일(uniform) 기반 `AnimRig` 계산은 CPU로 옮겨 링크 시간 폭발과 GPU 프로세스 행을 막는다.
 */
function buildFragSrc(isQuaker: boolean): string {
  return `#version 300 es
#define IS_QUAKER ${isQuaker ? 1 : 0}
precision highp float;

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
uniform int   uPropPasses;
uniform float uPropScaleIn;
uniform float uPropScaleOut;
uniform int   uBadgePasses;
uniform float uBadgeScaleIn;
uniform float uBadgeScaleOut;
uniform vec4  uRig0; // offset.xyz, roll
uniform vec4  uRig1; // scale.xyz, yawAdd
uniform vec4  uRig2; // pitchAdd, eyeShift.xy, eyeBlink
uniform vec4  uRig3; // floorGlow, floorScale, floorShiftX, wingFlap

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
  float wingFlap;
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
  r.wingFlap = uRig3.w;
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
  wl.xy = rot2(0.28 + rig.wingFlap) * wl.xy;
  float dwL = sdEllipsoid(wl - vec3(-0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  vec3 wr = pq - vec3(0.44, -0.43, -0.03);
  wr.xy = rot2(-0.28 - rig.wingFlap) * wr.xy;
  float dwR = sdEllipsoid(wr - vec3(0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  return min(d, min(dwL, dwR));
#else
  return sdMongleBody(q, uShape) * sMin;
#endif
}

#if IS_QUAKER == 0
float thoughtBubbleScale(float cyc, float inA, float inB, float outA, float outB, float bounceAmp) {
  if (cyc < inA || cyc > outB) return 0.0;
  float popIn = smoothstep(inA, inB, cyc);
  float elastic = popIn + sin(popIn * 3.1415926) * bounceAmp * (1.0 - smoothstep(inB, inB + 0.09, cyc));
  float shrinkOut = 1.0 - smoothstep(outA, outB, cyc);
  return max(0.0, elastic * shrinkOut);
}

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
  wl.xy = rot2(0.28 + rig.wingFlap) * wl.xy;
  float dwL = sdEllipsoid(wl - vec3(-0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
  vec3 wr = pq - vec3(0.44, -0.43, -0.03);
  wr.xy = rot2(-0.28 - rig.wingFlap) * wr.xy;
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

const FRAG_SRC_MONGLE = buildFragSrc(false);
const FRAG_SRC_QUAKER = buildFragSrc(true);

export interface Mongle3DSpec {
  readonly baseId: number;
  readonly shape: MongleShape;
  readonly tone: IdentityTone;
  readonly quaker: QuakerMorph | null;
  readonly role: MongleRole;
  readonly state: MongleState;
  readonly activity: MongleActivity | null;
  readonly size: number;
  readonly tempo: number;
  readonly mini: boolean;
  readonly hideBadge: boolean;
  /**
   * 아바타가 선 자리. `live` 는 사이드바·머리 칩처럼 지금 상태를 보여 주는 자리, `transcript` 는 대화 기록 줄마다 반복되는
   * 발화자 표식이다. 대화 표식은 쉬는 동안 늘 정지하고, 가벼운 모션에서는 작업 중·호출이 아니면 정지한다.
   */
  readonly placement: MonglePlacement;
}

export type MonglePlacement = "live" | "transcript";

/** 그리기 예산 등급 — 계측 카운터가 등급별 복사 횟수를 센다. */
type BudgetTier = "active" | "idle" | "frozen";

type ShaderVariant = "mongle" | "quaker";

interface Uniforms {
  readonly uTime: WebGLUniformLocation | null;
  readonly uTempo: WebGLUniformLocation | null;
  readonly uPhase: WebGLUniformLocation | null;
  readonly uFuzz: WebGLUniformLocation | null;
  readonly uYaw: WebGLUniformLocation | null;
  readonly uPitch: WebGLUniformLocation | null;
  readonly uShape: WebGLUniformLocation | null;
  readonly uQuaker: WebGLUniformLocation | null;
  readonly uState: WebGLUniformLocation | null;
  readonly uActivity: WebGLUniformLocation | null;
  readonly uPrevState: WebGLUniformLocation | null;
  readonly uPrevActivity: WebGLUniformLocation | null;
  readonly uRole: WebGLUniformLocation | null;
  readonly uMini: WebGLUniformLocation | null;
  readonly uStatic: WebGLUniformLocation | null;
  readonly uLightBg: WebGLUniformLocation | null;
  readonly uBaseCol: WebGLUniformLocation | null;
  readonly uFragOffset: WebGLUniformLocation | null;
  readonly uLoopZero: WebGLUniformLocation | null;
  readonly uPropPasses: WebGLUniformLocation | null;
  readonly uPropScaleIn: WebGLUniformLocation | null;
  readonly uPropScaleOut: WebGLUniformLocation | null;
  readonly uBadgePasses: WebGLUniformLocation | null;
  readonly uBadgeScaleIn: WebGLUniformLocation | null;
  readonly uBadgeScaleOut: WebGLUniformLocation | null;
  readonly uRig0: WebGLUniformLocation | null;
  readonly uRig1: WebGLUniformLocation | null;
  readonly uRig2: WebGLUniformLocation | null;
  readonly uRig3: WebGLUniformLocation | null;
}

interface ParallelShaderCompileExt {
  readonly COMPLETION_STATUS_KHR: number;
}

type ProgramSlot =
  | { readonly status: "linking"; readonly program: WebGLProgram; readonly vs: WebGLShader; readonly fs: WebGLShader }
  | { readonly status: "ready"; readonly program: WebGLProgram; readonly uniforms: Uniforms }
  | { readonly status: "failed" };

interface MongleAnimRig {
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
  floorGlow: number;
  floorScale: number;
  floorShiftX: number;
  wingFlap: number;
}

const GLSL_PI = 3.14159;
const GLSL_TAU = 6.28318;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function mix(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function computeAnimRigFor(
  state: number,
  activity: number,
  t: number,
  frozen: number,
  quaker: number,
  mini: number,
): MongleAnimRig {
  const r: MongleAnimRig = {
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
    floorGlow: 0,
    floorScale: 1,
    floorShiftX: 0,
    wingFlap: 0,
  };

  if (frozen === 1) {
    // 정지 자세 — 움직임을 꺼도 상태와 활동의 실루엣은 읽힌다.
    if (state === 1) {
      if (activity === 1) { r.eyeX = -0.04; r.eyeY = 0.04; }
      else if (activity === 2) { r.eyeX = 0.0; r.eyeY = -0.04; }
      else if (activity === 3) { r.eyeX = -0.03; r.eyeY = -0.04; r.eyeBlink = 0.8; }
      else if (activity === 4) { r.scaleX = 1.05; r.scaleY = 0.93; r.scaleZ = 1.02; }
      else if (activity === 5) { r.eyeX = 0.04; r.eyeY = 0.025; }
      else if (activity === 6) { r.eyeX = 0.045; r.eyeY = 0.0; }
      else if (activity === 7) { r.eyeBlink = 0.76; }
      else if (activity === 8) { r.scaleX = 0.90; r.scaleY = 1.08; r.scaleZ = 0.94; r.eyeBlink = 0.36; }
      else if (activity === 9) { r.eyeBlink = 0.56; }
    } else if (state === 2) {
      r.eyeY = 0.04;
      r.floorGlow = 0.85;
    } else if (state === 3) {
      r.roll = -0.14;
      r.eyeX = -0.04;
      r.floorGlow = 0.85;
      r.floorShiftX = -0.10;
    } else if (state === 4) {
      r.scaleX = 0.95; r.scaleY = 1.07; r.scaleZ = 1.0;
      r.offY = 0.04;
      r.floorGlow = 0.92;
      r.floorScale = 1.15;
    } else if (state === 6 || state === 7) {
      r.scaleX = 1.06; r.scaleY = 0.92; r.scaleZ = 1.03;
      r.offY = -0.05;
    }
    return r;
  }

  if (quaker > 0) {
    const wAmp = (state === 1 || state === 2) ? 0.30 : (state === 7 || state === 9 ? 0.03 : 0.14);
    const wSpd = (state === 1 || state === 2) ? 6.8 : 3.2;
    r.wingFlap = Math.sin(t * wSpd) * wAmp;
  }

  if (mini === 1) {
    if (state === 1) {
      const b = Math.sin(t * 4.4);
      r.scaleX = 1.0 + b * 0.06;
      r.scaleY = 1.0 - b * 0.07;
      r.scaleZ = 1.0 + b * 0.04;
    }
    return r;
  }

  if (state === 0) {
    const breath = Math.sin(t * 2.1);
    r.scaleX = 1.0 + breath * 0.022;
    r.scaleY = 1.0 - breath * 0.024;
    r.scaleZ = 1.0 + breath * 0.015;
    r.offY = Math.sin(t * 1.45) * 0.030;
    r.roll = Math.sin(t * 1.15) * 0.042;
    r.yawAdd = Math.sin(t * 0.9) * 0.055;
    const bt = fract(t / 4.8);
    if (bt > 0.92 && bt < 0.98) {
      const bp = Math.sin(((bt - 0.92) / 0.06) * GLSL_PI);
      r.eyeBlink = mix(1.0, 0.10, bp);
    }
  } else if (state === 1) {
    r.roll = Math.sin(t * 1.65) * 0.065;
    if (activity === 0) {
      const cyc = fract(t / 3.8);
      if (cyc < 0.72) {
        const b = Math.sin((cyc / 0.72) * GLSL_PI * 4.0);
        r.scaleX = 1.0 + b * 0.06;
        r.scaleY = 1.0 - b * 0.07;
        r.scaleZ = 1.0 + b * 0.04;
        r.offY = Math.max(0.0, -b) * 0.05;
      } else {
        const hp = (cyc - 0.72) / 0.28;
        const jump = Math.sin(hp * GLSL_PI);
        r.offY = jump * 0.19;
        r.scaleX = 1.0 - jump * 0.07;
        r.scaleY = 1.0 + jump * 0.09;
        r.scaleZ = 1.0 - jump * 0.05;
      }
      r.eyeX = Math.sin(t * 1.7) * 0.045;
      r.eyeY = Math.cos(t * 1.1) * 0.015;
      const bt = fract(t / 4.2);
      if (bt > 0.92 && bt < 0.98) r.eyeBlink = 0.12;
    } else if (activity === 1) {
      const w = Math.sin(t * 2.2);
      r.roll = -0.14 + w * 0.06;
      r.pitchAdd = -0.06;
      r.scaleX = 1.0 + w * 0.025;
      r.scaleY = 1.0 - w * 0.025;
      r.eyeX = Math.sin(t * 1.5) * 0.045;
      r.eyeY = 0.045;
    } else if (activity === 2) {
      const scan = Math.sin(t * 2.6);
      r.pitchAdd = 0.08 + Math.sin(t * 5.2) * 0.025;
      r.scaleX = 1.02;
      r.scaleY = 0.98;
      r.eyeX = scan * 0.055;
      r.eyeY = -0.04;
    } else if (activity === 3) {
      const w = Math.sin(t * 7.8);
      r.scaleX = 1.0 + w * 0.075;
      r.scaleY = 1.0 - w * 0.085;
      r.scaleZ = 1.0 + w * 0.04;
      r.offY = Math.max(0.0, -w) * 0.045;
      r.eyeX = -0.02;
      r.eyeY = -0.035;
      r.eyeBlink = 0.82;
    } else if (activity === 4) {
      const p = fract(t * 0.85);
      const j = Math.max(0.0, Math.sin(p * GLSL_PI));
      const sq = Math.sin(p * GLSL_TAU);
      r.offY = Math.pow(j, 0.85) * 0.22;
      r.scaleX = 1.0 - sq * 0.09;
      r.scaleY = 1.0 + sq * 0.10;
      r.scaleZ = 1.0 - sq * 0.06;
      r.eyeBlink = (p < 0.18 || p > 0.82) ? 0.45 : 1.0;
    } else if (activity === 5) {
      const sc = Math.sin(t * 2.6);
      r.offX = sc * 0.11;
      r.yawAdd = sc * 0.22;
      r.scaleX = 0.97;
      r.scaleY = 1.04;
      r.eyeX = sc * 0.055;
      r.eyeY = 0.025;
    } else if (activity === 6) {
      const w = Math.sin(t * 4.2);
      r.offY = Math.max(0.0, w) * 0.09;
      r.scaleX = 1.0 - w * 0.05;
      r.scaleY = 1.0 + w * 0.06;
      r.yawAdd = 0.14;
      r.eyeX = 0.045;
      r.eyeY = 0.01;
    } else if (activity === 7) {
      const talk = Math.abs(Math.sin(t * 5.8));
      r.offY = talk * 0.065;
      r.scaleX = 1.0 - talk * 0.035;
      r.scaleY = 1.0 + talk * 0.045;
      r.eyeBlink = 0.78;
    } else if (activity === 8) {
      const sq = 0.5 + 0.5 * Math.sin(t * 3.8);
      r.scaleX = mix(1.05, 0.84, sq);
      r.scaleY = mix(0.95, 1.12, sq);
      r.scaleZ = mix(1.02, 0.90, sq);
      r.roll = Math.sin(t * 1.9) * 0.16;
      r.eyeBlink = mix(0.9, 0.32, sq);
    } else {
      // background: 느린 호흡과 반쯤 감은 눈
      const bg = Math.sin(t * 2.2);
      r.scaleX = 1.0 + bg * 0.045;
      r.scaleY = 1.0 - bg * 0.05;
      r.scaleZ = 1.0 + bg * 0.02;
      r.eyeBlink = 0.56;
    }
  } else if (state === 2) {
    const cyc = fract(t / 2.2);
    let hop = 0.0;
    if (cyc < 0.22) hop = Math.sin((cyc / 0.22) * GLSL_PI);
    else if (cyc > 0.26 && cyc < 0.44) hop = Math.sin(((cyc - 0.26) / 0.18) * GLSL_PI) * 0.62;
    r.offY = hop * 0.22;
    r.scaleX = 1.0 - hop * 0.08;
    r.scaleY = 1.0 + hop * 0.10;
    r.scaleZ = 1.0 - hop * 0.05;
    r.eyeY = 0.04;
    r.floorGlow = 0.95 - hop * 0.45;
    r.floorScale = 1.05 - hop * 0.30;
  } else if (state === 3) {
    const sw = Math.sin(t * 2.0);
    r.roll = sw * 0.19;
    r.yawAdd = sw * 0.12;
    r.eyeX = sw * 0.04;
    r.eyeY = 0.01;
    r.floorGlow = 0.85;
    r.floorShiftX = -sw * 0.12;
  } else if (state === 4) {
    const pr = 0.5 + 0.5 * Math.sin(t * 2.1);
    r.scaleX = mix(1.03, 0.93, pr);
    r.scaleY = mix(0.96, 1.09, pr);
    r.offY = pr * 0.07;
    r.floorGlow = mix(0.65, 1.0, pr);
    r.floorScale = mix(0.95, 1.22, pr);
  } else if (state === 5) {
    const b = Math.sin(t * 2.5);
    r.offY = b * 0.045 + 0.02;
    r.scaleX = 1.0 - b * 0.025;
    r.scaleY = 1.0 + b * 0.03;
    r.roll = Math.sin(t * 1.4) * 0.05;
  } else if (state === 6) {
    const b = Math.sin(t * 1.5);
    r.scaleX = 1.07 + b * 0.015;
    r.scaleY = 0.91 - b * 0.015;
    r.scaleZ = 1.04;
    r.offY = -0.05;
  } else if (state === 7) {
    const sl = Math.sin(t * 1.15);
    r.scaleX = 1.05 + sl * 0.03;
    r.scaleY = 0.92 - sl * 0.03;
    r.scaleZ = 1.03;
    r.offY = -0.06;
    r.pitchAdd = 0.08;
  } else if (state === 8) {
    const cyc = fract(t / 2.6);
    if (cyc < 0.22) {
      r.offX = Math.sin(cyc * 95.0) * 0.055 * (1.0 - cyc / 0.22);
      r.roll = Math.sin(cyc * 70.0) * 0.07;
    }
    r.scaleX = 1.02;
    r.scaleY = 0.97;
  }

  return r;
}

function computeMongleAnimRig(p: DrawParams): MongleAnimRig {
  const t = (p.time + p.phase) / Math.max(p.tempo, 0.5);
  const curr = computeAnimRigFor(p.state, p.activity, t, p.frozen, p.quaker, p.mini);
  if (p.frozen === 1 || p.transBlend >= 0.999 || (p.prevState === p.state && p.prevActivity === p.activity)) {
    return curr;
  }
  const prev = computeAnimRigFor(p.prevState, p.prevActivity, t, p.frozen, p.quaker, p.mini);
  const k = smoothstep(0.0, 1.0, clamp(p.transBlend, 0.0, 1.0));
  return {
    offX: mix(prev.offX, curr.offX, k),
    offY: mix(prev.offY, curr.offY, k),
    offZ: mix(prev.offZ, curr.offZ, k),
    scaleX: mix(prev.scaleX, curr.scaleX, k),
    scaleY: mix(prev.scaleY, curr.scaleY, k),
    scaleZ: mix(prev.scaleZ, curr.scaleZ, k),
    roll: mix(prev.roll, curr.roll, k),
    yawAdd: mix(prev.yawAdd, curr.yawAdd, k),
    pitchAdd: mix(prev.pitchAdd, curr.pitchAdd, k),
    eyeX: mix(prev.eyeX, curr.eyeX, k),
    eyeY: mix(prev.eyeY, curr.eyeY, k),
    eyeBlink: mix(prev.eyeBlink, curr.eyeBlink, k),
    floorGlow: mix(prev.floorGlow, curr.floorGlow, k),
    floorScale: mix(prev.floorScale, curr.floorScale, k),
    floorShiftX: mix(prev.floorShiftX, curr.floorShiftX, k),
    wingFlap: mix(prev.wingFlap, curr.wingFlap, k),
  };
}

interface MountedAvatar {
  readonly canvas: HTMLCanvasElement;
  readonly observed: boolean;
  spec: Mongle3DSpec;
  visible: boolean;
  hadZeroRect: boolean;
  lastRenderedAt: number;
  staticKey: string | null;
  ctx: CanvasRenderingContext2D | null | undefined;
  tier: BudgetTier;
  prevState: MongleState;
  prevActivity: MongleActivity | null;
  transProgress: number;
  transStartedAt: number;
}

type GlSurface = HTMLCanvasElement | OffscreenCanvas;

interface SharedEngine {
  surface: GlSurface;
  gl: WebGL2RenderingContext;
  parallelCompile: ParallelShaderCompileExt | null;
  programs: Record<ShaderVariant, ProgramSlot | null>;
  activeProgram: WebGLProgram | null;
  /** OffscreenCanvas 면 한 묶음을 `transferToImageBitmap()` 한 번으로 떠서 모든 아바타 캔버스에 나눠 붙인다. */
  bitmapSnapshot: boolean;
  /** 아틀라스가 필요한 크기보다 크게 남아 있기 시작한 시각 — 잠깐의 큰 묶음 뒤에 바로 줄였다 늘리는 재할당을 막는다. */
  oversizedSince: number | null;
}

/** 한 번 그린 모습 — 같은 모습(사양+시각+해상도)의 아바타는 이 결과 하나를 함께 복사한다. */
interface DrawJob {
  readonly key: string;
  readonly variant: ShaderVariant;
  readonly res: number;
  readonly params: DrawParams;
  readonly targets: MountedAvatar[];
}

interface DrawParams {
  readonly time: number;
  readonly tempo: number;
  readonly phase: number;
  readonly fuzz: number;
  readonly shape: number;
  readonly quaker: number;
  readonly state: number;
  readonly activity: number;
  readonly prevState: number;
  readonly prevActivity: number;
  readonly transBlend: number;
  readonly role: number;
  readonly mini: number;
  readonly frozen: number;
  readonly lightBg: number;
  readonly color: Rgb;
}

export interface AtlasSlot {
  /** 입력 배열에서의 위치. */
  readonly index: number;
  /** 아틀라스 좌상단 기준 픽셀 좌표(2D 캔버스 좌표계). */
  readonly x: number;
  readonly y: number;
}

export interface AtlasBatch {
  readonly width: number;
  readonly height: number;
  readonly slots: readonly AtlasSlot[];
}

/** 개발용 계측 — 누적 횟수다. 두 시점의 차이를 경과 시간으로 나눠 초당 횟수를 낸다. */
export interface MongleRenderStats {
  /** rAF 콜백으로 렌더 루프가 깨어난 횟수. */
  frames: number;
  /** 잠든 루프를 다음 그릴 시각에 맞춰 타이머가 깨운 횟수(이어서 rAF 한 번을 요청한다). */
  timerWakes: number;
  /** 셰이더 호출(drawArrays) 횟수 — 같은 모습은 한 번만 센다. */
  draws: number;
  /** 같은 모습을 다시 그리지 않고 공유한 아바타 수. */
  sharedDraws: number;
  /** WebGL 아틀라스 스냅숏(묶음) 횟수 — OffscreenCanvas 에서는 transferToImageBitmap 횟수와 같다. */
  snapshots: number;
  /** 아바타 2D 캔버스로의 drawImage 횟수. */
  copies: number;
  /** copies 중 작업 중·사람 호출(running·awaiting·decision·review·error) 아바타 몫. */
  copiesActive: number;
  /** copies 중 그 밖에 움직이는(숨쉬는) 아바타 몫. */
  copiesIdle: number;
  /** copies 중 정지 자세를 (상태·테마가 바뀌어) 다시 그린 몫. */
  copiesFrozen: number;
}

const ATLAS_MAX_SIZE = 1024;
const ATLAS_GRANULE = 64;
const ATLAS_SHRINK_AFTER_MS = 2000;
/** 간격으로 쉬는 아바타만 남았을 때 타이머로 재우고, 목표 시각보다 이만큼 일찍 깨워 rAF 콜백 지연을 흡수한다. */
const WAKE_EARLY_MS = 4;
/** 부드러운 모드 박자: 남은 시간이 이보다 짧으면 타이머 없이 rAF 로 이어 간다(60Hz 한 프레임 남짓). */
const RAF_CHAIN_MS = 20;

let engine: SharedEngine | null = null;
let engineUnavailable = false;
let rafId: number | null = null;
let timerId: ReturnType<typeof setTimeout> | null = null;
/** 타이머가 깨운 목표 시각(rAF 타임스탬프 기준). 그 타이머가 청한 프레임에서 한 번 쓰고 비운다. */
let wakeTarget: number | null = null;
/** rAF 를 바로 이어 청한 프레임의 타임스탬프 — 다음 프레임과의 간격으로 vsync 주기를 잰다. */
let chainedFrom: number | null = null;
/**
 * 지금까지 본 가장 짧은 연속 프레임 간격(= vsync 주기 추정). 모르면 null. 실제보다 길게 잡지 않으므로(최솟값) 이 안쪽에서 이어
 * 청한 rAF 는 늘 그릴 것이 있다. 주사율이 낮아지면 짧게 남은 값은 이어 가기를 줄일 뿐 헛걸음을 만들지 않는다.
 */
let vsyncMs: number | null = null;
let startTime = 0;
let fuzzSetting = DEFAULT_AVATAR_FUZZ;
let fuzzPreview: number | null = null;
let documentObserved = false;
let intersectionObserver: IntersectionObserver | null = null;
let osReducedMotion = false;
const mounted = new Map<HTMLCanvasElement, MountedAvatar>();
const visibleObserved = new Set<MountedAvatar>();
let mountedVersion = 0;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let scrollerEntriesCache = new WeakMap<Element, { readonly version: number; readonly entries: readonly MountedAvatar[] }>();

/** 정지(frozen) 아바타 2D 스프라이트 소형 LRU 캐시 — 빠른 스크롤 점프 시 WebGL 재드로우·GPU 동기화 없이 즉시 복사한다. */
const FROZEN_SPRITE_CACHE_LIMIT = 64;
const frozenSprites = new Map<string, HTMLCanvasElement>();
const EMPTY_MOUNTED_ENTRIES: readonly MountedAvatar[] = [];
const SCROLL_OVERFLOW_RE = /^(auto|scroll|overlay)$/;
let scrollRootLookupCache: WeakMap<Element, Element | null> | null = null;
const rootObservers = new Map<Element, { readonly observer: IntersectionObserver; count: number }>();

function handleIntersectionEntries(entries: readonly IntersectionObserverEntry[]): void {
  const newlyVisible: MountedAvatar[] = [];
  const toRelease: MountedAvatar[] = [];
  for (const item of entries) {
    const target = mounted.get(item.target as HTMLCanvasElement);
    if (!target || !target.observed) continue;
    const next = item.isIntersecting;
    if (next === target.visible) continue;
    target.visible = next;
    if (next) {
      if (target.hadZeroRect) {
        target.hadZeroRect = false;
        mountedVersion += 1;
      }
      visibleObserved.add(target);
      newlyVisible.push(target);
    } else {
      visibleObserved.delete(target);
      toRelease.push(target);
    }
  }
  for (const target of toRelease) releaseCanvasBacking(target);
  if (newlyVisible.length > 0) renderEntriesNow(newlyVisible);
}

function findScrollRoot(canvas: HTMLCanvasElement): Element | null {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return null;
  if (scrollRootLookupCache === null) {
    scrollRootLookupCache = new WeakMap();
    queueMicrotask(() => { scrollRootLookupCache = null; });
  }
  const cache = scrollRootLookupCache;
  const visited: Element[] = [];
  let cur = canvas.parentElement;
  let found: Element | null = null;
  while (cur && cur !== document.documentElement && cur !== document.body) {
    if (cache.has(cur)) {
      found = cache.get(cur) ?? null;
      break;
    }
    visited.push(cur);
    const style = window.getComputedStyle(cur);
    if (SCROLL_OVERFLOW_RE.test(style.overflowY) || SCROLL_OVERFLOW_RE.test(style.overflowX)) {
      found = cur;
      break;
    }
    cur = cur.parentElement;
  }
  for (const el of visited) cache.set(el, found);
  return found;
}

function acquireObserverFor(canvas: HTMLCanvasElement): { readonly observer: IntersectionObserver; readonly root: Element | null } | null {
  if (!intersectionObserver) return null;
  const root = findScrollRoot(canvas);
  if (!root) return { observer: intersectionObserver, root: null };
  let slot = rootObservers.get(root);
  if (!slot) {
    slot = {
      observer: new IntersectionObserver(handleIntersectionEntries, { root, rootMargin: "480px 120px" }),
      count: 0,
    };
    rootObservers.set(root, slot);
  }
  slot.count += 1;
  return { observer: slot.observer, root };
}

function releaseObserverFor(canvas: HTMLCanvasElement, root: Element | null): void {
  if (!root) {
    intersectionObserver?.unobserve(canvas);
    return;
  }
  const slot = rootObservers.get(root);
  if (!slot) return;
  slot.observer.unobserve(canvas);
  slot.count -= 1;
  if (slot.count <= 0) {
    slot.observer.disconnect();
    rootObservers.delete(root);
  }
}

function clearFrozenSprites(): void {
  for (const sprite of frozenSprites.values()) {
    sprite.width = 0;
    sprite.height = 0;
  }
  frozenSprites.clear();
}

function getFrozenSprite(key: string): HTMLCanvasElement | undefined {
  const hit = frozenSprites.get(key);
  if (!hit) return undefined;
  frozenSprites.delete(key);
  frozenSprites.set(key, hit);
  return hit;
}

function putFrozenSprite(key: string, source: CanvasImageSource, x: number, y: number, res: number): void {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return;
  let sprite = frozenSprites.get(key);
  if (!sprite) {
    if (frozenSprites.size >= FROZEN_SPRITE_CACHE_LIMIT) {
      const oldestKey = frozenSprites.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = frozenSprites.get(oldestKey);
        if (oldest) {
          oldest.width = 0;
          oldest.height = 0;
        }
        frozenSprites.delete(oldestKey);
      }
    }
    sprite = document.createElement("canvas");
  } else {
    frozenSprites.delete(key);
  }
  if (sprite.width !== res || sprite.height !== res) {
    sprite.width = res;
    sprite.height = res;
  }
  const ctx = sprite.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, res, res);
  ctx.drawImage(source, x, y, res, res, 0, 0, res, res);
  frozenSprites.set(key, sprite);
}

function getScrollerEntries(scroller: Element): readonly MountedAvatar[] {
  const cached = scrollerEntriesCache.get(scroller);
  if (cached && cached.version === mountedVersion) return cached.entries;
  if (typeof scroller.querySelector === "function" && !scroller.querySelector("canvas.mongle-avatar")) {
    scrollerEntriesCache.set(scroller, { version: mountedVersion, entries: EMPTY_MOUNTED_ENTRIES });
    return EMPTY_MOUNTED_ENTRIES;
  }
  const measured: { entry: MountedAvatar; top: number }[] = [];
  for (const entry of mounted.values()) {
    if (!entry.observed || !scroller.contains(entry.canvas)) continue;
    const rect = entry.canvas.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      entry.hadZeroRect = true;
      continue;
    }
    entry.hadZeroRect = false;
    measured.push({ entry, top: rect.top });
  }
  measured.sort((a, b) => a.top - b.top);
  const entries = measured.map((item) => item.entry);
  scrollerEntriesCache.set(scroller, { version: mountedVersion, entries });
  return entries;
}

const renderStats: MongleRenderStats = {
  frames: 0,
  timerWakes: 0,
  draws: 0,
  sharedDraws: 0,
  snapshots: 0,
  copies: 0,
  copiesActive: 0,
  copiesIdle: 0,
  copiesFrozen: 0,
};
if (typeof globalThis !== "undefined") {
  (globalThis as { __fleetMongleRenderStats?: MongleRenderStats }).__fleetMongleRenderStats = renderStats;
}

/** 계측 값의 복사본. 실측은 `globalThis.__fleetMongleRenderStats` 를 두 번 읽어 차이를 낸다. */
export function readMongleRenderStats(): MongleRenderStats {
  return { ...renderStats };
}

function clampFuzz(value: number): number {
  return Math.max(MIN_AVATAR_FUZZ, Math.min(MAX_AVATAR_FUZZ, value));
}

export function currentAvatarFuzz(): number {
  return fuzzPreview ?? fuzzSetting;
}

/** 서버 설정의 솜결 값을 반영한다. */
export function setAvatarFuzzSetting(value: number): void {
  const next = clampFuzz(value);
  if (fuzzSetting === next) return;
  fuzzSetting = next;
  invalidateAllStatic();
}

/** 설정 슬라이더 드래그 중 즉각 미리보기 — 저장 완료 또는 닫힐 때 null 로 해제한다. */
export function setAvatarFuzzPreview(value: number | null): void {
  const next = value === null ? null : clampFuzz(value);
  if (fuzzPreview === next) return;
  fuzzPreview = next;
  invalidateAllStatic();
}

function invalidateAllStatic(): void {
  clearFrozenSprites();
  for (const entry of mounted.values()) entry.staticKey = null;
  scheduleLoop();
}

function isLightTheme(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "light";
}

function isSteppedMotion(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.stateMotion === "stepped";
}

/** 작업 중이거나 사람을 부르는 아바타 — 가벼운 모션에서도 활동별 모션을 초당 30번 그린다. */
function isActiveSpec(spec: Mongle3DSpec): boolean {
  return spec.state === "running" || CALLING_STATES.has(spec.state);
}

function isMotionFrozenFor(spec: Mongle3DSpec, stepped: boolean): boolean {
  if (osReducedMotion) return true;
  if (spec.state === "fresh") return true;
  if (spec.placement === "transcript" && (spec.state === "idle" || (stepped && !isActiveSpec(spec)))) return true;
  return false;
}

/** 움직이는 아바타의 그리기 박자. gate 0 이면 매 rAF 프레임 그린다. */
function framePacingFor(spec: Mongle3DSpec, stepped: boolean): FramePacing {
  if (stepped) return isActiveSpec(spec) ? STEPPED_ACTIVE_PACING : STEPPED_IDLE_PACING;
  return spec.state === "idle" && spec.size < 36 ? SMALL_IDLE_PACING : EVERY_FRAME;
}

function ensureDocumentObservers(): void {
  if (documentObserved || typeof window === "undefined" || typeof document === "undefined") return;
  documentObserved = true;

  if (typeof window.matchMedia === "function") {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    osReducedMotion = query.matches;
    query.addEventListener("change", (event) => {
      osReducedMotion = event.matches;
      invalidateAllStatic();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleLoop();
  });

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => {
      invalidateAllStatic();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-state-motion"],
    });
  }

  if (typeof IntersectionObserver !== "undefined") {
    intersectionObserver = new IntersectionObserver(handleIntersectionEntries, { rootMargin: "480px 120px" });

    // 느린 연속 스크롤(<200px)은 스크롤러별 IntersectionObserver(rootMargin: "480px 120px")가 네이티브로
    // 선행 준비·해제한다. 급격한 점프(>=200px, 스크롤바 드래그·Home/End 등)만 첫 페인트 직전 O(log N) 이분 탐색과
    // 정지 스프라이트 캐시로 클립 안쪽(±32px)을 즉시 채우고, 원거리 잔여 백킹은 멈춤 뒤 250ms 유휴 정리가 회수한다.
    const lastScrollTop = new WeakMap<Element, number>();
    const sweepFarVisible = (scroller: Element): void => {
      if (visibleObserved.size === 0 || document.hidden) return;
      const sRect = scroller.getBoundingClientRect();
      const exitTop = Math.max(0, sRect.top) - 480;
      const exitBottom = Math.min(window.innerHeight || 900, sRect.bottom) + 480;
      const toRelease: MountedAvatar[] = [];
      for (const entry of visibleObserved) {
        if (!scroller.contains(entry.canvas)) continue;
        const rect = entry.canvas.getBoundingClientRect();
        if (rect.bottom < exitTop || rect.top > exitBottom) toRelease.push(entry);
      }
      for (const entry of toRelease) {
        entry.visible = false;
        visibleObserved.delete(entry);
        releaseCanvasBacking(entry);
      }
    };

    const lowerBoundByBottom = (list: readonly MountedAvatar[], enterTop: number): { index: number; sawZeroRect: boolean } => {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const r = list[mid]!.canvas.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return { index: 0, sawZeroRect: true };
        if (r.bottom <= enterTop) lo = mid + 1;
        else hi = mid;
      }
      return { index: lo, sawZeroRect: false };
    };

    document.addEventListener(
      "scroll",
      (event) => {
        if (mounted.size === 0 || document.hidden) return;
        const scroller = event.target instanceof Element ? event.target : document.scrollingElement;
        if (!scroller) return;
        const top = scroller.scrollTop;
        const prev = lastScrollTop.get(scroller);
        lastScrollTop.set(scroller, top);
        if (prev === undefined ? top < 200 : Math.abs(top - prev) < 200) return;

        let entries = getScrollerEntries(scroller);
        if (entries.length === 0) return;

        // 1. 순수 읽기 단계: 스크롤러 클립 사각형 + Y-정렬 이분 탐색으로 뷰포트 안쪽만 읽고 DOM 쓰기를 섞지 않는다.
        const sRect = scroller.getBoundingClientRect();
        const clipTop = Math.max(0, sRect.top);
        const clipBottom = Math.min(window.innerHeight || 900, sRect.bottom);
        const enterTop = clipTop - 32;
        const enterBottom = clipBottom + 32;

        let search = lowerBoundByBottom(entries, enterTop);
        if (search.sawZeroRect) {
          mountedVersion += 1;
          entries = getScrollerEntries(scroller);
          if (entries.length === 0) return;
          search = lowerBoundByBottom(entries, enterTop);
        }

        const newlyVisible: MountedAvatar[] = [];
        let pastBottomStreak = 0;
        for (let i = Math.max(0, search.index - 4); i < entries.length; i += 1) {
          const entry = entries[i]!;
          const rect = entry.canvas.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (rect.top >= enterBottom) {
            pastBottomStreak += 1;
            if (pastBottomStreak >= 4) break;
            continue;
          }
          pastBottomStreak = 0;
          if (!entry.visible && rect.bottom > enterTop) {
            newlyVisible.push(entry);
          }
        }

        // 2. 순수 쓰기 단계: 새로 보이는 아바타만 첫 페인트 직전에 즉시 그린다(해제는 IO·유휴 정리 담당).
        if (newlyVisible.length > 0) {
          for (const entry of newlyVisible) {
            entry.visible = true;
            visibleObserved.add(entry);
          }
          renderEntriesNow(newlyVisible);
        }

        // 연속 순간 점프로 IO 전환을 건너뛴 원거리 캔버스는 스크롤이 멈춘 뒤 한 번에 정리한다.
        if (idleReleaseTimer !== null) clearTimeout(idleReleaseTimer);
        idleReleaseTimer = setTimeout(() => {
          idleReleaseTimer = null;
          sweepFarVisible(scroller);
        }, 250);
      },
      { capture: true, passive: true },
    );
  }
}

const LINK_POLL_MS = 40;

function readUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): Uniforms {
  return {
    uTime: gl.getUniformLocation(program, "uTime"),
    uTempo: gl.getUniformLocation(program, "uTempo"),
    uPhase: gl.getUniformLocation(program, "uPhase"),
    uFuzz: gl.getUniformLocation(program, "uFuzz"),
    uYaw: gl.getUniformLocation(program, "uYaw"),
    uPitch: gl.getUniformLocation(program, "uPitch"),
    uShape: gl.getUniformLocation(program, "uShape"),
    uQuaker: gl.getUniformLocation(program, "uQuaker"),
    uState: gl.getUniformLocation(program, "uState"),
    uActivity: gl.getUniformLocation(program, "uActivity"),
    uPrevState: gl.getUniformLocation(program, "uPrevState"),
    uPrevActivity: gl.getUniformLocation(program, "uPrevActivity"),
    uRole: gl.getUniformLocation(program, "uRole"),
    uMini: gl.getUniformLocation(program, "uMini"),
    uStatic: gl.getUniformLocation(program, "uStatic"),
    uLightBg: gl.getUniformLocation(program, "uLightBg"),
    uBaseCol: gl.getUniformLocation(program, "uBaseCol"),
    uFragOffset: gl.getUniformLocation(program, "uFragOffset"),
    uLoopZero: gl.getUniformLocation(program, "uLoopZero"),
    uPropPasses: gl.getUniformLocation(program, "uPropPasses"),
    uPropScaleIn: gl.getUniformLocation(program, "uPropScaleIn"),
    uPropScaleOut: gl.getUniformLocation(program, "uPropScaleOut"),
    uBadgePasses: gl.getUniformLocation(program, "uBadgePasses"),
    uBadgeScaleIn: gl.getUniformLocation(program, "uBadgeScaleIn"),
    uBadgeScaleOut: gl.getUniformLocation(program, "uBadgeScaleOut"),
    uRig0: gl.getUniformLocation(program, "uRig0"),
    uRig1: gl.getUniformLocation(program, "uRig1"),
    uRig2: gl.getUniformLocation(program, "uRig2"),
    uRig3: gl.getUniformLocation(program, "uRig3"),
  };
}

function finalizeProgramSlot(
  activeEngine: SharedEngine,
  variant: ShaderVariant,
  program: WebGLProgram,
  vs: WebGLShader,
  fs: WebGLShader,
): ProgramSlot | null {
  const { gl } = activeEngine;
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    if (gl.isContextLost?.() === true) {
      activeEngine.programs[variant] = null;
      return null;
    }
    const failed: ProgramSlot = { status: "failed" };
    activeEngine.programs[variant] = failed;
    return failed;
  }
  const ready: ProgramSlot = { status: "ready", program, uniforms: readUniforms(gl, program) };
  activeEngine.programs[variant] = ready;
  return ready;
}

/**
 * 변형별(일반 몽글 / 퀘이커) WebGL 프로그램을 필요 시점에 1회 생성한다.
 * `KHR_parallel_shader_compile` 지원 시 메인 스레드를 막지 않고 백그라운드 링크 완료를 폴링한다.
 */
function ensureProgram(activeEngine: SharedEngine, variant: ShaderVariant): ProgramSlot | null {
  const existing = activeEngine.programs[variant];
  const { gl, parallelCompile } = activeEngine;
  if (existing) {
    if (existing.status !== "linking") return existing;
    if (parallelCompile && gl.isContextLost?.() !== true) {
      if (!gl.getProgramParameter(existing.program, parallelCompile.COMPLETION_STATUS_KHR)) {
        return existing;
      }
    }
    return finalizeProgramSlot(activeEngine, variant, existing.program, existing.vs, existing.fs);
  }

  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vs || !fs || !program) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (program) gl.deleteProgram(program);
    if (gl.isContextLost?.() === true) return null;
    const failed: ProgramSlot = { status: "failed" };
    activeEngine.programs[variant] = failed;
    return failed;
  }

  gl.shaderSource(vs, VERT_SRC);
  gl.compileShader(vs);
  gl.shaderSource(fs, variant === "quaker" ? FRAG_SRC_QUAKER : FRAG_SRC_MONGLE);
  gl.compileShader(fs);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);

  if (parallelCompile && gl.isContextLost?.() !== true) {
    if (!gl.getProgramParameter(program, parallelCompile.COMPLETION_STATUS_KHR)) {
      const linking: ProgramSlot = { status: "linking", program, vs, fs };
      activeEngine.programs[variant] = linking;
      return linking;
    }
  }

  return finalizeProgramSlot(activeEngine, variant, program, vs, fs);
}

const GL_ATTRIBUTES = {
  alpha: true,
  antialias: false,
  premultipliedAlpha: false,
  powerPreference: "low-power",
} as const;

/**
 * 공용 WebGL 표면. OffscreenCanvas 를 쓸 수 있으면 묶음마다 비트맵 한 장으로 넘겨받아(복사 없이 버퍼를 넘김)
 * 아바타 캔버스마다 WebGL 스냅숏을 다시 뜨지 않게 하고, 없으면 예전처럼 DOM 캔버스에서 바로 복사한다.
 */
function createSurface(): { surface: GlSurface; gl: WebGL2RenderingContext; bitmapSnapshot: boolean } | null {
  if (typeof OffscreenCanvas !== "undefined" && typeof OffscreenCanvas.prototype.transferToImageBitmap === "function") {
    const surface = new OffscreenCanvas(ATLAS_GRANULE, ATLAS_GRANULE);
    const gl = surface.getContext("webgl2", { ...GL_ATTRIBUTES, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null;
    if (gl) return { surface, gl, bitmapSnapshot: true };
  }
  const surface = document.createElement("canvas");
  surface.width = ATLAS_GRANULE;
  surface.height = ATLAS_GRANULE;
  const gl = surface.getContext("webgl2", { ...GL_ATTRIBUTES, preserveDrawingBuffer: true });
  if (gl) return { surface, gl, bitmapSnapshot: false };
  return null;
}

function initEngine(): SharedEngine | null {
  if (engine) return engine;
  if (engineUnavailable || typeof document === "undefined") return null;

  const created = createSurface();
  if (!created) {
    engineUnavailable = true;
    return null;
  }
  const { surface, gl, bitmapSnapshot } = created;
  if (gl.isContextLost?.() === true) return null;

  const rawExt = gl.getExtension("KHR_parallel_shader_compile") as ParallelShaderCompileExt | null | undefined;
  const parallelCompile = rawExt && typeof rawExt.COMPLETION_STATUS_KHR === "number" ? rawExt : null;

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.enable(gl.SCISSOR_TEST);
  gl.clearColor(0, 0, 0, 0);

  surface.addEventListener("webglcontextlost", (event: Event) => {
    event.preventDefault();
    engine = null;
    clearFrozenSprites();
    stopLoop();
  });
  surface.addEventListener("webglcontextrestored", () => {
    engine = null;
    engineUnavailable = false;
    invalidateAllStatic();
  });

  engine = {
    surface,
    gl,
    parallelCompile,
    programs: { mongle: null, quaker: null },
    activeProgram: null,
    bitmapSnapshot,
    oversizedSince: null,
  };
  if (startTime === 0) startTime = typeof performance !== "undefined" ? performance.now() : Date.now();
  return engine;
}

function resolveCanvasResolution(size: number): number {
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2.5) : 1;
  const target = Math.ceil(Math.max(12, size) * dpr);
  if (size <= 24) return Math.min(Math.max(target, 56), 72);
  if (size <= 48) return Math.min(Math.max(target, 84), 128);
  return Math.min(Math.max(target, 144), MAX_GL_SIZE);
}

function resolveDrawParams(
  entry: MountedAvatar,
  frozen: boolean,
  time: number,
  lightBg: boolean,
  fuzz: number,
): DrawParams {
  const { spec } = entry;
  const stateCode = STATE_CODE[spec.state];
  const activityCode = spec.activity ? ACTIVITY_CODE[spec.activity] : 0;
  const transBlend = frozen ? 1 : entry.transProgress;
  return {
    time,
    tempo: spec.tempo,
    phase: spec.baseId * 1.73,
    fuzz,
    shape: spec.quaker ? 10 : SHAPE_CODE[spec.shape],
    quaker: spec.quaker ? QUAKER_CODE[spec.quaker] : 0,
    state: stateCode,
    activity: activityCode,
    prevState: transBlend >= 1 ? stateCode : STATE_CODE[entry.prevState],
    prevActivity: transBlend >= 1 ? activityCode : (entry.prevActivity ? ACTIVITY_CODE[entry.prevActivity] : 0),
    transBlend,
    role: spec.hideBadge && spec.role === "commodore" ? 2 : ROLE_CODE[spec.role],
    mini: spec.mini ? 1 : 0,
    frozen: frozen ? 1 : 0,
    lightBg: lightBg ? 1 : 0,
    color: spec.quaker
      ? QUAKER_PASTEL_TONES[spec.quaker]
      : spec.role === "commodore"
        ? PLUSH_VIVID_TONES[spec.tone]
        : FLEET_PASTEL_TONES[spec.tone],
  };
}

/** 셰이더에 넘기는 값 전부와 해상도로 만든 열쇠 — 같으면 픽셀이 같으므로 한 번만 그린다. */
function drawKey(res: number, p: DrawParams): string {
  return `${res}|${p.time}|${p.tempo}|${p.phase}|${p.fuzz}|${p.shape}|${p.quaker}|${p.state}|${p.activity}|${p.prevState}|${p.prevActivity}|${p.transBlend}|${p.role}|${p.mini}|${p.frozen}|${p.lightBg}|${p.color.join(",")}`;
}

/**
 * 이번 프레임에 그릴 해상도들을 아틀라스 묶음으로 배치한다(큰 것부터 선반 채우기). 한 묶음이 `maxSize` 를 넘으면
 * 다음 묶음으로 넘긴다. 각 묶음은 WebGL 스냅숏 한 번으로 아바타 캔버스들에 복사된다.
 */
export function planAtlasBatches(resolutions: readonly number[], maxSize: number = ATLAS_MAX_SIZE): AtlasBatch[] {
  const order = resolutions.map((_, index) => index).sort((a, b) => (resolutions[b] ?? 0) - (resolutions[a] ?? 0) || a - b);
  const batches: { width: number; height: number; slots: AtlasSlot[] }[] = [];
  let current: { width: number; height: number; slots: AtlasSlot[] } | null = null;
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const index of order) {
    const res = Math.min(resolutions[index] ?? 0, maxSize);
    if (current && x + res > maxSize) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    if (!current || y + res > maxSize) {
      current = { width: 0, height: 0, slots: [] };
      batches.push(current);
      x = 0;
      y = 0;
      rowHeight = 0;
    }
    current.slots.push({ index, x, y });
    x += res;
    rowHeight = Math.max(rowHeight, res);
    current.width = Math.max(current.width, x);
    current.height = Math.max(current.height, y + rowHeight);
  }
  return batches;
}

function ceilToGranule(value: number): number {
  return Math.min(ATLAS_MAX_SIZE, Math.max(ATLAS_GRANULE, Math.ceil(value / ATLAS_GRANULE) * ATLAS_GRANULE));
}

/** 아틀라스 표면 크기를 맞춘다. 키우는 건 바로, 줄이는 건 넉넉한 상태가 잠시 이어진 뒤에만 한다. */
function fitSurface(activeEngine: SharedEngine, width: number, height: number, now: number): void {
  const { surface } = activeEngine;
  const needW = ceilToGranule(width);
  const needH = ceilToGranule(height);
  if (surface.width < needW || surface.height < needH) {
    surface.width = Math.max(surface.width, needW);
    surface.height = Math.max(surface.height, needH);
    activeEngine.oversizedSince = null;
    return;
  }
  if (surface.width * surface.height > 4 * needW * needH) {
    if (activeEngine.oversizedSince === null) {
      activeEngine.oversizedSince = now;
    } else if (now - activeEngine.oversizedSince >= ATLAS_SHRINK_AFTER_MS) {
      surface.width = needW;
      surface.height = needH;
      activeEngine.oversizedSince = null;
    }
    return;
  }
  activeEngine.oversizedSince = null;
}

function isBadgeState(state: number): boolean {
  return state === 5 || state === 7 || state === 8;
}

function applyUniforms(gl: WebGL2RenderingContext, uniforms: Uniforms, p: DrawParams): void {
  const rig = computeMongleAnimRig(p);
  const hasStateProps = p.state === 1 && p.activity !== 0;
  const hasPrevProps = p.prevState === 1 && p.prevActivity !== 0;
  const propsBlending = p.frozen === 0 && p.transBlend < 0.999 && (p.prevState !== p.state || p.prevActivity !== p.activity);
  let propPasses = 0;
  let propScaleIn = 1.0;
  let propScaleOut = 0.0;
  if (p.mini === 0 && p.quaker === 0) {
    if (!propsBlending) {
      if (hasStateProps) propPasses = 1;
    } else if (hasStateProps || hasPrevProps) {
      const tb = smoothstep(0.0, 1.0, clamp(p.transBlend, 0.0, 1.0));
      propPasses = 2;
      propScaleIn = smoothstep(0.25, 1.0, tb);
      propScaleOut = 1.0 - smoothstep(0.0, 0.65, tb);
    }
  }

  const badgeBlending = p.frozen === 0 && p.transBlend < 0.999 && p.prevState !== p.state;
  let badgePasses = 0;
  let badgeScaleIn = 1.0;
  let badgeScaleOut = 0.0;
  if (p.mini === 0) {
    if (!badgeBlending) {
      if (isBadgeState(p.state)) badgePasses = 1;
    } else if (isBadgeState(p.state) || isBadgeState(p.prevState)) {
      const tb = smoothstep(0.0, 1.0, clamp(p.transBlend, 0.0, 1.0));
      badgePasses = 2;
      badgeScaleIn = smoothstep(0.25, 1.0, tb);
      badgeScaleOut = 1.0 - smoothstep(0.0, 0.65, tb);
    }
  }

  gl.uniform1f(uniforms.uTime, p.time);
  gl.uniform1f(uniforms.uTempo, p.tempo);
  gl.uniform1f(uniforms.uPhase, p.phase);
  gl.uniform1f(uniforms.uFuzz, p.fuzz);
  gl.uniform1f(uniforms.uYaw, -0.24);
  gl.uniform1f(uniforms.uPitch, 0.06);
  gl.uniform1i(uniforms.uShape, p.shape);
  gl.uniform1i(uniforms.uQuaker, p.quaker);
  gl.uniform1i(uniforms.uState, p.state);
  gl.uniform1i(uniforms.uActivity, p.activity);
  gl.uniform1i(uniforms.uPrevState, p.prevState);
  gl.uniform1i(uniforms.uPrevActivity, p.prevActivity);
  gl.uniform1i(uniforms.uRole, p.role);
  gl.uniform1i(uniforms.uMini, p.mini);
  gl.uniform1i(uniforms.uStatic, p.frozen);
  gl.uniform1i(uniforms.uLightBg, p.lightBg);
  gl.uniform3f(uniforms.uBaseCol, p.color[0], p.color[1], p.color[2]);
  gl.uniform1i(uniforms.uLoopZero, 0);
  gl.uniform1i(uniforms.uPropPasses, propPasses);
  gl.uniform1f(uniforms.uPropScaleIn, propScaleIn);
  gl.uniform1f(uniforms.uPropScaleOut, propScaleOut);
  gl.uniform1i(uniforms.uBadgePasses, badgePasses);
  gl.uniform1f(uniforms.uBadgeScaleIn, badgeScaleIn);
  gl.uniform1f(uniforms.uBadgeScaleOut, badgeScaleOut);
  gl.uniform4f(uniforms.uRig0, rig.offX, rig.offY, rig.offZ, rig.roll);
  gl.uniform4f(uniforms.uRig1, rig.scaleX, rig.scaleY, rig.scaleZ, rig.yawAdd);
  gl.uniform4f(uniforms.uRig2, rig.pitchAdd, rig.eyeX, rig.eyeY, rig.eyeBlink);
  gl.uniform4f(uniforms.uRig3, rig.floorGlow, rig.floorScale, rig.floorShiftX, rig.wingFlap);
}

function copyToTarget(entry: MountedAvatar, source: CanvasImageSource, x: number, y: number, res: number): void {
  const { canvas } = entry;
  if (canvas.width !== res || canvas.height !== res) {
    canvas.width = res;
    canvas.height = res;
  }
  if (entry.ctx === undefined) entry.ctx = canvas.getContext("2d");
  const ctx = entry.ctx;
  if (!ctx) return;
  ctx.clearRect(0, 0, res, res);
  ctx.drawImage(source, x, y, res, res, 0, 0, res, res);
  renderStats.copies += 1;
  if (entry.tier === "active") renderStats.copiesActive += 1;
  else if (entry.tier === "idle") renderStats.copiesIdle += 1;
  else renderStats.copiesFrozen += 1;
}

/** 이번 프레임의 모습들을 아틀라스에 모아 그린 뒤, 묶음마다 스냅숏 한 번으로 아바타 캔버스에 나눠 붙인다. */
function renderJobs(activeEngine: SharedEngine, jobs: readonly DrawJob[], now: number): void {
  const { gl } = activeEngine;
  for (const batch of planAtlasBatches(jobs.map((job) => job.res))) {
    fitSurface(activeEngine, batch.width, batch.height, now);
    const surfaceHeight = activeEngine.surface.height;
    for (const slot of batch.slots) {
      const job = jobs[slot.index];
      if (!job) continue;
      const programSlot = activeEngine.programs[job.variant];
      if (!programSlot || programSlot.status !== "ready") continue;
      if (activeEngine.activeProgram !== programSlot.program) {
        gl.useProgram(programSlot.program);
        activeEngine.activeProgram = programSlot.program;
      }
      const vpY = surfaceHeight - slot.y - job.res;
      gl.viewport(slot.x, vpY, job.res, job.res);
      gl.scissor(slot.x, vpY, job.res, job.res);
      gl.clear(gl.COLOR_BUFFER_BIT);
      applyUniforms(gl, programSlot.uniforms, job.params);
      // 예전 단일 캔버스(좌하단 원점, 320px)에서와 똑같은 gl_FragCoord 로 털 지터를 계산해 픽셀을 그대로 둔다.
      gl.uniform2f(programSlot.uniforms.uFragOffset, -slot.x, MAX_GL_SIZE - job.res - vpY);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      renderStats.draws += 1;
      renderStats.sharedDraws += job.targets.length - 1;
    }

    renderStats.snapshots += 1;
    if (activeEngine.bitmapSnapshot) {
      const bitmap = (activeEngine.surface as OffscreenCanvas).transferToImageBitmap();
      try {
        copyBatch(batch, jobs, bitmap);
      } finally {
        bitmap.close();
      }
    } else {
      copyBatch(batch, jobs, activeEngine.surface as HTMLCanvasElement);
    }
  }
}

function copyBatch(batch: AtlasBatch, jobs: readonly DrawJob[], source: CanvasImageSource): void {
  for (const slot of batch.slots) {
    const job = jobs[slot.index];
    if (!job) continue;
    if (job.params.frozen === 1) putFrozenSprite(job.key, source, slot.x, slot.y, job.res);
    for (const target of job.targets) copyToTarget(target, source, slot.x, slot.y, job.res);
  }
}

function staticSignature(spec: Mongle3DSpec, lightBg: boolean, fuzz: number): string {
  return `${spec.baseId}:${spec.shape}:${spec.tone}:${spec.quaker ?? ""}:${spec.role}:${spec.state}:${spec.activity ?? ""}:${spec.size}:${spec.mini ? 1 : 0}:${spec.hideBadge ? 1 : 0}:${lightBg ? 1 : 0}:${fuzz.toFixed(2)}`;
}

function clearWakeTimer(): void {
  if (timerId !== null) clearTimeout(timerId);
  timerId = null;
}

function stopLoop(): void {
  if (rafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(rafId);
  }
  rafId = null;
  wakeTarget = null;
  chainedFrom = null;
  clearWakeTimer();
}

function requestFrame(): void {
  if (rafId !== null) return;
  if (typeof requestAnimationFrame === "function") {
    rafId = requestAnimationFrame(tick);
  }
}

/** 다음 프레임을 바로 이어 청한다. 그 프레임에서 두 타임스탬프의 간격으로 vsync 주기를 잰다. */
function chainFrame(frameTime: number): void {
  if (rafId !== null) return;
  requestFrame();
  if (rafId !== null) chainedFrom = frameTime;
}

/** 다음 그릴 때까지 남은 시간(프레임 타임스탬프 기준). `gate` 는 rAF 로 이어 갈 때, `target` 은 타이머로 깨울 때 쓴다. */
interface NextDue {
  gate: number;
  target: number;
}

/**
 * 다음 그릴 때까지 루프를 재운다. `plain` 은 부드러운 모드 박자(타임스탬프만 보는) 아바타, `anchored` 는 가벼운 모션 예산
 * 등급이다. Infinity 면 깨울 일이 생길 때(scheduleLoop)까지 잔다.
 *
 * 예산 등급은 다음 그릴 시각이 바로 다음 vsync 안쪽일 때만 rAF 를 잇고, 아니면 타이머로 잔다. 고정 여유(RAF_CHAIN_MS)로 이으면
 * 120Hz 에서는 그 사이 vsync 마다 그릴 것 없는 프레임이 끼어든다(30fps 묶음 둘이 16ms 떨어지면 묶음마다 한 번씩 헛걸음).
 */
function sleepFor(plain: NextDue, anchored: NextDue, frameTime: number): void {
  if (!Number.isFinite(plain.gate) && !Number.isFinite(anchored.gate)) return;
  // 남은 시간은 지금 시각으로 잰다 — 지난 vsync 타임스탬프로 불린 프레임에서는 타임스탬프 기준 거리가 실제보다 짧다.
  // rAF 타임스탬프와 performance.now() 는 같은 시계다.
  const wallNow = typeof performance !== "undefined" ? Math.max(frameTime, performance.now()) : frameTime;
  if (Number.isFinite(plain.gate) && frameTime + plain.gate - wallNow <= RAF_CHAIN_MS) {
    chainFrame(frameTime);
    return;
  }
  // 이어 청한 프레임의 타임스탬프는 frameTime 에서 vsync 한 칸 뒤다 — 그때 gate 를 넘으면 그 프레임은 반드시 그린다. vsync 주기를
  // 아직 모르면 예전 여유로 한 번 이어 주기를 잰다(처음 한 번은 헛걸음할 수 있다).
  const anchoredChain = vsyncMs !== null ? anchored.gate <= vsyncMs : frameTime + anchored.gate - wallNow <= RAF_CHAIN_MS;
  if (Number.isFinite(anchored.gate) && anchoredChain) {
    chainFrame(frameTime);
    return;
  }
  const target = frameTime + Math.min(plain.target, anchored.target);
  clearWakeTimer();
  timerId = setTimeout(() => {
    timerId = null;
    renderStats.timerWakes += 1;
    wakeTarget = target;
    requestFrame();
  }, Math.max(0, target - WAKE_EARLY_MS - wallNow));
}

function tick(now: number): void {
  rafId = null;
  const woken = wakeTarget;
  wakeTarget = null;
  if (chainedFrom !== null) {
    const gap = now - chainedFrom;
    if (gap > 2 && gap < 50) vsyncMs = vsyncMs === null ? gap : Math.min(vsyncMs, gap);
    chainedFrom = null;
  }
  renderStats.frames += 1;
  if (typeof document !== "undefined" && document.hidden) return;
  if (mounted.size === 0) return;

  const activeEngine = initEngine();
  if (!activeEngine || activeEngine.gl.isContextLost?.() === true) return;

  const elapsedSec = (now - startTime) * 0.001;
  const lightBg = isLightTheme();
  const fuzz = currentAvatarFuzz();
  const stepped = isSteppedMotion();

  const jobs = new Map<string, DrawJob>();
  const enqueue = (entry: MountedAvatar, variant: ShaderVariant, frozen: boolean, time: number) => {
    entry.tier = frozen ? "frozen" : isActiveSpec(entry.spec) ? "active" : "idle";
    const res = resolveCanvasResolution(entry.spec.size);
    const params = resolveDrawParams(entry, frozen, time, lightBg, fuzz);
    const key = drawKey(res, params);
    const job = jobs.get(key);
    if (job) job.targets.push(entry);
    else jobs.set(key, { key, variant, res, params, targets: [entry] });
  };

  const plain: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };
  const anchored: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };
  let hasLinking = false;

  for (const entry of mounted.values()) {
    if (!entry.visible) continue;
    const variant: ShaderVariant = entry.spec.quaker ? "quaker" : "mongle";
    const programSlot = ensureProgram(activeEngine, variant);
    if (!programSlot || programSlot.status === "failed") continue;
    if (programSlot.status === "linking") {
      hasLinking = true;
      continue;
    }

    const frozen = isMotionFrozenFor(entry.spec, stepped);
    if (frozen) {
      entry.prevState = entry.spec.state;
      entry.prevActivity = entry.spec.activity;
      entry.transProgress = 1;
      const res = resolveCanvasResolution(entry.spec.size);
      const key = staticSignature(entry.spec, lightBg, fuzz);
      if (entry.staticKey !== key || entry.canvas.width !== res || entry.canvas.height !== res) {
        entry.tier = "frozen";
        const params = resolveDrawParams(entry, true, 0, lightBg, fuzz);
        const dKey = drawKey(res, params);
        const cached = getFrozenSprite(dKey);
        if (cached) {
          copyToTarget(entry, cached, 0, 0, res);
        } else {
          const job = jobs.get(dKey);
          if (job) job.targets.push(entry);
          else jobs.set(dKey, { key: dKey, variant, res, params, targets: [entry] });
        }
        entry.staticKey = key;
        entry.lastRenderedAt = now;
      }
      continue;
    }

    if (entry.transProgress < 1) {
      const nextProgress = Math.min(1, Math.max(0, (now - entry.transStartedAt) / POSE_TRANSITION_MS));
      entry.transProgress = nextProgress;
      if (nextProgress >= 1) {
        entry.prevState = entry.spec.state;
        entry.prevActivity = entry.spec.activity;
      }
    }

    const transitioning = entry.transProgress < 1;
    const pacing = !stepped && transitioning ? EVERY_FRAME : framePacingFor(entry.spec, stepped);
    // 타이머가 깨운 프레임은 목표 시각에 닿은 것으로 본다(지난 vsync 타임스탬프로 불려도 헛걸음하지 않게).
    const entryNow = pacing.anchored && woken !== null ? Math.max(now, woken) : now;
    const sinceLast = entryNow - entry.lastRenderedAt;
    const next = pacing.anchored ? anchored : plain;
    // 아래 남은 시간은 모두 프레임 타임스탬프(now) 기준으로 바꿔 sleepFor 에 넘긴다.
    if (pacing.gate > 0 && sinceLast < pacing.gate) {
      next.gate = Math.min(next.gate, pacing.gate - sinceLast + (entryNow - now));
      next.target = Math.min(next.target, pacing.period - sinceLast + (entryNow - now));
      continue;
    }
    enqueue(entry, variant, false, elapsedSec);
    entry.lastRenderedAt = entryNow;
    entry.staticKey = null;
    next.gate = Math.min(next.gate, pacing.gate + (entryNow - now));
    next.target = Math.min(next.target, pacing.period + (entryNow - now));
  }

  if (hasLinking) {
    plain.gate = Math.min(plain.gate, LINK_POLL_MS);
    plain.target = Math.min(plain.target, LINK_POLL_MS);
  }
  if (jobs.size > 0) renderJobs(activeEngine, [...jobs.values()], now);
  sleepFor(plain, anchored, now);
}

function scheduleLoop(): void {
  if (typeof document !== "undefined" && document.hidden) return;
  if (mounted.size === 0 || rafId !== null) return;
  clearWakeTimer();
  requestFrame();
}

function releaseCanvasBacking(entry: MountedAvatar): void {
  entry.ctx = undefined;
  entry.staticKey = null;
  if (entry.canvas.width !== 0) entry.canvas.width = 0;
  if (entry.canvas.height !== 0) entry.canvas.height = 0;
}

/**
 * 뷰포트 여유 반경(rootMargin) 안에 새로 들어온 캔버스를 IntersectionObserver 콜백 안에서 즉시 그린다.
 * Chromium 렌더 단계(IO → Paint) 안에서 백킹을 채우므로 빠른 점프 스크롤에서도 빈 프레임이 생기지 않는다.
 */
function renderEntriesNow(targets: readonly MountedAvatar[]): void {
  if (typeof document !== "undefined" && document.hidden) return;

  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const elapsedSec = (now - startTime) * 0.001;
  const lightBg = isLightTheme();
  const fuzz = currentAvatarFuzz();
  const stepped = isSteppedMotion();

  let activeEngine: SharedEngine | null = null;
  const jobs = new Map<string, DrawJob>();
  let needsLoop = false;

  for (const entry of targets) {
    if (!entry.visible) continue;
    const frozen = isMotionFrozenFor(entry.spec, stepped);
    const res = resolveCanvasResolution(entry.spec.size);
    const time = frozen ? 0 : elapsedSec;
    if (frozen) {
      entry.prevState = entry.spec.state;
      entry.prevActivity = entry.spec.activity;
      entry.transProgress = 1;
      const sig = staticSignature(entry.spec, lightBg, fuzz);
      if (entry.staticKey === sig && entry.canvas.width === res && entry.canvas.height === res) continue;
      entry.tier = "frozen";
      const params = resolveDrawParams(entry, true, 0, lightBg, fuzz);
      const key = drawKey(res, params);
      const cached = getFrozenSprite(key);
      if (cached) {
        entry.staticKey = sig;
        entry.lastRenderedAt = now;
        copyToTarget(entry, cached, 0, 0, res);
        continue;
      }
      if (!activeEngine) {
        activeEngine = initEngine();
        if (!activeEngine || activeEngine.gl.isContextLost?.() === true) return;
      }
      const variant: ShaderVariant = entry.spec.quaker ? "quaker" : "mongle";
      const programSlot = ensureProgram(activeEngine, variant);
      if (!programSlot || programSlot.status === "failed") continue;
      if (programSlot.status === "linking") {
        needsLoop = true;
        continue;
      }
      entry.staticKey = sig;
      const job = jobs.get(key);
      if (job) job.targets.push(entry);
      else jobs.set(key, { key, variant, res, params, targets: [entry] });
      entry.lastRenderedAt = now;
      continue;
    }

    entry.staticKey = null;
    needsLoop = true;
    if (!activeEngine) {
      activeEngine = initEngine();
      if (!activeEngine || activeEngine.gl.isContextLost?.() === true) return;
    }
    const variant: ShaderVariant = entry.spec.quaker ? "quaker" : "mongle";
    const programSlot = ensureProgram(activeEngine, variant);
    if (!programSlot || programSlot.status === "failed") continue;
    if (programSlot.status === "linking") continue;

    entry.tier = isActiveSpec(entry.spec) ? "active" : "idle";
    const params = resolveDrawParams(entry, false, time, lightBg, fuzz);
    const key = drawKey(res, params);
    const job = jobs.get(key);
    if (job) job.targets.push(entry);
    else jobs.set(key, { key, variant, res, params, targets: [entry] });
    entry.lastRenderedAt = now;
  }

  if (activeEngine && jobs.size > 0) renderJobs(activeEngine, [...jobs.values()], now);
  if (needsLoop) scheduleLoop();
}

/** 캔버스를 공용 3D 플러시 렌더러에 등록하거나 사양을 갱신한다. */
export function mountMongle3DCanvas(canvas: HTMLCanvasElement, spec: Mongle3DSpec): () => void {
  ensureDocumentObservers();
  // Desktop PopupPortal처럼 별도 문서(ownerDocument !== document)에 붙은 캔버스는 주 문서의
  // IntersectionObserver가 가시성을 알리지 못하므로 지연하지 않고 바로 그린다.
  const inOwnDocument = typeof document !== "undefined" && (!canvas.ownerDocument || canvas.ownerDocument === document);
  const observed = intersectionObserver !== null && inOwnDocument;
  if (observed) {
    if (canvas.width !== 0) canvas.width = 0;
    if (canvas.height !== 0) canvas.height = 0;
  }
  const entry: MountedAvatar = {
    canvas,
    observed,
    spec,
    visible: !observed,
    hadZeroRect: false,
    lastRenderedAt: 0,
    staticKey: null,
    ctx: undefined,
    tier: "idle",
    prevState: spec.state,
    prevActivity: spec.activity,
    transProgress: 1,
    transStartedAt: 0,
  };
  mounted.set(canvas, entry);
  mountedVersion += 1;
  const acquired = observed ? acquireObserverFor(canvas) : null;
  if (acquired) acquired.observer.observe(canvas);
  else scheduleLoop();
  return () => {
    if (acquired) releaseObserverFor(canvas, acquired.root);
    mounted.delete(canvas);
    visibleObserved.delete(entry);
    mountedVersion += 1;
    // 이전 스크롤 캐시에 분리된 MountedAvatar/HTMLCanvasElement 참조가 남지 않도록 즉시 교체한다.
    scrollerEntriesCache = new WeakMap();
    releaseCanvasBacking(entry);
    if (mounted.size === 0) {
      if (idleReleaseTimer !== null) {
        clearTimeout(idleReleaseTimer);
        idleReleaseTimer = null;
      }
      for (const slot of rootObservers.values()) slot.observer.disconnect();
      rootObservers.clear();
      clearFrozenSprites();
      stopLoop();
    }
  };
}

export function updateMongle3DCanvas(canvas: HTMLCanvasElement, spec: Mongle3DSpec): void {
  const entry = mounted.get(canvas);
  if (!entry) return;
  const poseChanged = entry.spec.state !== spec.state || entry.spec.activity !== spec.activity;
  if (poseChanged) {
    if (isMotionFrozenFor(spec, isSteppedMotion())) {
      entry.prevState = spec.state;
      entry.prevActivity = spec.activity;
      entry.transProgress = 1;
    } else {
      entry.prevState = entry.spec.state;
      entry.prevActivity = entry.spec.activity;
      entry.transProgress = 0;
      entry.transStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    }
  }
  entry.spec = spec;
  entry.staticKey = null;
  if (entry.visible) scheduleLoop();
}
