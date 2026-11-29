import {
  DEFAULT_AVATAR_FUZZ,
  MAX_AVATAR_FUZZ,
  MIN_AVATAR_FUZZ,
  type MongleActivity,
  type MongleRole,
  type MongleShape,
  type MongleState,
  type QuakerMorph,
} from "../../shared/avatars.js";
import type { IdentityTone } from "../../shared/identity-tones.js";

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

type Rgb = readonly [number, number, number];

/** 일반 몽글 사령관(1–15) — Plush Vivid 팔레트. */
const PLUSH_VIVID_TONES: Readonly<Record<IdentityTone, Rgb>> = {
  crimson:  [0.96, 0.24, 0.30],
  amber:    [0.99, 0.67, 0.14],
  moss:     [0.10, 0.84, 0.36],
  teal:     [0.10, 0.80, 0.76],
  cerulean: [0.14, 0.68, 0.99],
  indigo:   [0.40, 0.42, 0.99],
  plum:     [0.94, 0.30, 0.82],
  rose:     [0.99, 0.36, 0.64],
};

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

/** 진급 퀘이커(토리·보리·도리) 시그니처 색 — Fleet Pastel 유지. */
const QUAKER_PASTEL_TONES: Readonly<Record<QuakerMorph, Rgb>> = {
  tori: FLEET_PASTEL_TONES.moss,
  bori: FLEET_PASTEL_TONES.crimson,
  dori: FLEET_PASTEL_TONES.cerulean,
};

const SHAPE_CODE: Readonly<Record<MongleShape, number>> = {
  bang: 0, gureum: 1, tteok: 2, kong: 3, mul: 4,
  kkot: 5, dol: 6, sat: 7, egg: 8, mandu: 9,
};

const QUAKER_CODE: Readonly<Record<QuakerMorph, number>> = {
  tori: 1, bori: 2, dori: 3,
};

const STATE_CODE: Readonly<Record<MongleState, number>> = {
  idle: 0, running: 1, awaiting: 2, decision: 3, review: 4,
  unseen: 5, done: 6, ended: 7, error: 8, fresh: 9,
};

const ACTIVITY_CODE: Readonly<Record<MongleActivity, number>> = {
  think: 1, read: 2, edit: 3, run: 4, fetch: 5,
  delegate: 6, text: 7, compact: 8, background: 9,
};

const ROLE_CODE: Readonly<Record<MongleRole, number>> = {
  commodore: 0, commander: 1, member: 2,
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

const FRAG_SRC = `#version 300 es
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
uniform int   uRole;      // 0=commodore, 1=commander, 2=member
uniform int   uMini;      // 1 = mini tier (<=12px, simple squish without props/badges)
uniform int   uStatic;    // 1 = frozen resting pose (reduced-motion / still transcript marker)
uniform int   uLightBg;   // 1 = light theme ambient lift
uniform vec3  uBaseCol;
uniform vec2  uFragOffset; // atlas slot -> legacy 320px canvas pixel coords (keeps fur jitter identical)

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

AnimRig computeAnim() {
  AnimRig r;
  r.offset = vec3(0.0);
  r.scale = vec3(1.0);
  r.roll = 0.0;
  r.yawAdd = 0.0;
  r.pitchAdd = 0.0;
  r.eyeShift = vec2(0.0);
  r.eyeBlink = 1.0;
  r.floorGlow = 0.0;
  r.floorScale = 1.0;
  r.floorShiftX = 0.0;
  r.wingFlap = 0.0;

  if (uStatic == 1) {
    // 정지 자세 — 움직임을 꺼도 상태와 활동의 실루엣은 읽힌다.
    if (uState == 1) {
      if (uActivity == 1) r.eyeShift = vec2(-0.04, 0.04);
      else if (uActivity == 2) r.eyeShift = vec2(0.0, -0.04);
      else if (uActivity == 3) { r.eyeShift = vec2(-0.03, -0.04); r.eyeBlink = 0.8; }
      else if (uActivity == 4) r.scale = vec3(1.05, 0.93, 1.02);
      else if (uActivity == 5) r.eyeShift = vec2(0.04, 0.025);
      else if (uActivity == 6) r.eyeShift = vec2(0.045, 0.0);
      else if (uActivity == 7) r.eyeBlink = 0.76;
      else if (uActivity == 8) { r.scale = vec3(0.90, 1.08, 0.94); r.eyeBlink = 0.36; }
      else if (uActivity == 9) r.eyeBlink = 0.56;
    } else if (uState == 2) {
      r.eyeShift = vec2(0.0, 0.04);
      r.floorGlow = 0.85;
    } else if (uState == 3) {
      r.roll = -0.14;
      r.eyeShift = vec2(-0.04, 0.0);
      r.floorGlow = 0.85;
      r.floorShiftX = -0.10;
    } else if (uState == 4) {
      r.scale = vec3(0.95, 1.07, 1.0);
      r.offset.y = 0.04;
      r.floorGlow = 0.92;
      r.floorScale = 1.15;
    } else if (uState == 6 || uState == 7) {
      r.scale = vec3(1.06, 0.92, 1.03);
      r.offset.y = -0.05;
    }
    return r;
  }

  float t = (uTime + uPhase) / max(uTempo, 0.5);

  if (uQuaker > 0) {
    float wAmp = (uState == 1 || uState == 2) ? 0.30 : (uState == 7 || uState == 9 ? 0.03 : 0.14);
    float wSpd = (uState == 1 || uState == 2) ? 6.8 : 3.2;
    r.wingFlap = sin(t * wSpd) * wAmp;
  }

  if (uMini == 1) {
    if (uState == 1) {
      float b = sin(t * 4.4);
      r.scale = vec3(1.0 + b * 0.06, 1.0 - b * 0.07, 1.0 + b * 0.04);
    }
    return r;
  }

  if (uState == 0) {
    float breath = sin(t * 2.1);
    r.scale = vec3(1.0 + breath * 0.022, 1.0 - breath * 0.024, 1.0 + breath * 0.015);
    r.offset.y = sin(t * 1.45) * 0.030;
    r.roll = sin(t * 1.15) * 0.042;
    r.yawAdd = sin(t * 0.9) * 0.055;
    float bt = fract(t / 4.8);
    if (bt > 0.92 && bt < 0.98) {
      float bp = sin((bt - 0.92) / 0.06 * 3.14159);
      r.eyeBlink = mix(1.0, 0.10, bp);
    }
  } else if (uState == 1) {
    r.roll = sin(t * 1.65) * 0.065;
    if (uActivity == 0) {
      float cyc = fract(t / 3.8);
      if (cyc < 0.72) {
        float b = sin(cyc / 0.72 * 3.14159 * 4.0);
        r.scale = vec3(1.0 + b * 0.06, 1.0 - b * 0.07, 1.0 + b * 0.04);
        r.offset.y = max(0.0, -b) * 0.05;
      } else {
        float hp = (cyc - 0.72) / 0.28;
        float jump = sin(hp * 3.14159);
        r.offset.y = jump * 0.19;
        r.scale = vec3(1.0 - jump * 0.07, 1.0 + jump * 0.09, 1.0 - jump * 0.05);
      }
      r.eyeShift = vec2(sin(t * 1.7) * 0.045, cos(t * 1.1) * 0.015);
      float bt = fract(t / 4.2);
      if (bt > 0.92 && bt < 0.98) r.eyeBlink = 0.12;
    } else if (uActivity == 1) {
      float w = sin(t * 2.2);
      r.roll = -0.14 + w * 0.06;
      r.pitchAdd = -0.06;
      r.scale = vec3(1.0 + w * 0.025, 1.0 - w * 0.025, 1.0);
      r.eyeShift = vec2(sin(t * 1.5) * 0.045, 0.045);
    } else if (uActivity == 2) {
      float scan = sin(t * 2.6);
      r.pitchAdd = 0.08 + sin(t * 5.2) * 0.025;
      r.scale = vec3(1.02, 0.98, 1.0);
      r.eyeShift = vec2(scan * 0.055, -0.04);
    } else if (uActivity == 3) {
      float w = sin(t * 7.8);
      r.scale = vec3(1.0 + w * 0.075, 1.0 - w * 0.085, 1.0 + w * 0.04);
      r.offset.y = max(0.0, -w) * 0.045;
      r.eyeShift = vec2(-0.02, -0.035);
      r.eyeBlink = 0.82;
    } else if (uActivity == 4) {
      float p = fract(t * 0.85);
      float j = sin(p * 3.14159);
      float sq = sin(p * 6.28318);
      r.offset.y = pow(j, 0.85) * 0.22;
      r.scale = vec3(1.0 - sq * 0.09, 1.0 + sq * 0.10, 1.0 - sq * 0.06);
      r.eyeBlink = (p < 0.18 || p > 0.82) ? 0.45 : 1.0;
    } else if (uActivity == 5) {
      float sc = sin(t * 2.6);
      r.offset.x = sc * 0.11;
      r.yawAdd = sc * 0.22;
      r.scale = vec3(0.97, 1.04, 1.0);
      r.eyeShift = vec2(sc * 0.055, 0.025);
    } else if (uActivity == 6) {
      float w = sin(t * 4.2);
      r.offset.y = max(0.0, w) * 0.09;
      r.scale = vec3(1.0 - w * 0.05, 1.0 + w * 0.06, 1.0);
      r.yawAdd = 0.14;
      r.eyeShift = vec2(0.045, 0.01);
    } else if (uActivity == 7) {
      float talk = abs(sin(t * 5.8));
      r.offset.y = talk * 0.065;
      r.scale = vec3(1.0 - talk * 0.035, 1.0 + talk * 0.045, 1.0);
      r.eyeBlink = 0.78;
    } else if (uActivity == 8) {
      float sq = 0.5 + 0.5 * sin(t * 3.8);
      r.scale = vec3(mix(1.05, 0.84, sq), mix(0.95, 1.12, sq), mix(1.02, 0.90, sq));
      r.roll = sin(t * 1.9) * 0.16;
      r.eyeBlink = mix(0.9, 0.32, sq);
    } else {
      // background: 느린 호흡과 반쯤 감은 눈
      float bg = sin(t * 2.2);
      r.scale = vec3(1.0 + bg * 0.045, 1.0 - bg * 0.05, 1.0 + bg * 0.02);
      r.eyeBlink = 0.56;
    }
  } else if (uState == 2) {
    float cyc = fract(t / 2.2);
    float hop = 0.0;
    if (cyc < 0.22) hop = sin(cyc / 0.22 * 3.14159);
    else if (cyc > 0.26 && cyc < 0.44) hop = sin((cyc - 0.26) / 0.18 * 3.14159) * 0.62;
    r.offset.y = hop * 0.22;
    r.scale = vec3(1.0 - hop * 0.08, 1.0 + hop * 0.10, 1.0 - hop * 0.05);
    r.eyeShift = vec2(0.0, 0.04);
    r.floorGlow = 0.95 - hop * 0.45;
    r.floorScale = 1.05 - hop * 0.30;
  } else if (uState == 3) {
    float sw = sin(t * 2.0);
    r.roll = sw * 0.19;
    r.yawAdd = sw * 0.12;
    r.eyeShift = vec2(sw * 0.04, 0.01);
    r.floorGlow = 0.85;
    r.floorShiftX = -sw * 0.12;
  } else if (uState == 4) {
    float pr = 0.5 + 0.5 * sin(t * 2.1);
    r.scale = vec3(mix(1.03, 0.93, pr), mix(0.96, 1.09, pr), 1.0);
    r.offset.y = pr * 0.07;
    r.floorGlow = mix(0.65, 1.0, pr);
    r.floorScale = mix(0.95, 1.22, pr);
  } else if (uState == 5) {
    float b = sin(t * 2.5);
    r.offset.y = b * 0.045 + 0.02;
    r.scale = vec3(1.0 - b * 0.025, 1.0 + b * 0.03, 1.0);
    r.roll = sin(t * 1.4) * 0.05;
  } else if (uState == 6) {
    float b = sin(t * 1.5);
    r.scale = vec3(1.07 + b * 0.015, 0.91 - b * 0.015, 1.04);
    r.offset.y = -0.05;
  } else if (uState == 7) {
    float sl = sin(t * 1.15);
    r.scale = vec3(1.05 + sl * 0.03, 0.92 - sl * 0.03, 1.03);
    r.offset.y = -0.06;
    r.pitchAdd = 0.08;
  } else if (uState == 8) {
    float cyc = fract(t / 2.6);
    if (cyc < 0.22) {
      r.offset.x = sin(cyc * 95.0) * 0.055 * (1.0 - cyc / 0.22);
      r.roll = sin(cyc * 70.0) * 0.07;
    }
    r.scale = vec3(1.02, 0.97, 1.0);
  }

  return r;
}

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
  float d = sdMongleBody(q, uShape) * sMin;
  if (uQuaker > 0) {
    vec3 pq = q - vec3(0.0, 0.08, 0.0);
    vec3 wl = pq - vec3(-0.44, -0.43, -0.03);
    wl.xy = rot2(0.28 + rig.wingFlap) * wl.xy;
    float dwL = sdEllipsoid(wl - vec3(-0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
    vec3 wr = pq - vec3(0.44, -0.43, -0.03);
    wr.xy = rot2(-0.28 - rig.wingFlap) * wr.xy;
    float dwR = sdEllipsoid(wr - vec3(0.14, -0.06, 0.0), vec3(0.20, 0.125, 0.13)) * sMin;
    d = min(d, min(dwL, dwR));
  }
  return d;
}

vec2 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float t = (uStatic == 1) ? 0.0 : ((uTime + uPhase) / max(uTempo, 0.5));

  vec2 res = vec2(sdMongleBody(q, uShape) * sMin, 0.0);

  if (uQuaker > 0) {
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
  } else if (uMini == 0) {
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

    if (uState == 1) {
      if (uActivity == 1) {
        float pulse = (uStatic == 1) ? 0.0 : sin(t * 3.8) * 0.025;
        float d1 = sdSphere(q - vec3(0.46, 0.42 + pulse, 0.24), 0.048);
        float d2 = sdSphere(q - vec3(0.58, 0.56 + pulse * 1.4, 0.22), 0.072);
        float d3 = sdSphere(q - vec3(0.74, 0.72 + pulse * 1.8, 0.20), 0.105);
        res = opU(res, vec2(min(d1, min(d2, d3)) * sMin, 3.0));
        float tap = (uStatic == 1) ? 0.0 : abs(sin(t * 4.5)) * 0.045;
        float hand = sdSphere(q - vec3(-0.22, -0.34 + tap, 0.48), 0.11);
        res = opU(res, vec2(hand * sMin, 7.0));
      } else if (uActivity == 2) {
        vec3 bp = q - vec3(0.0, -0.38, 0.56);
        bp.yz = rot2(0.32) * bp.yz;
        vec3 pL = bp - vec3(-0.18, 0.0, 0.02); pL.xz = rot2(-0.28) * pL.xz;
        vec3 pR = bp - vec3( 0.18, 0.0, 0.02); pR.xz = rot2( 0.28) * pR.xz;
        float book = min(sdRoundBox(pL, vec3(0.17, 0.135, 0.02), 0.015),
                         sdRoundBox(pR, vec3(0.17, 0.135, 0.02), 0.015));
        res = opU(res, vec2(book * sMin, 3.0));
        float hL = sdSphere(q - vec3(-0.35, -0.42, 0.56), 0.10);
        float flip = (uStatic == 1) ? 0.0 : max(0.0, sin(t * 2.8)) * 0.09;
        float hR = sdSphere(q - vec3( 0.35, -0.42 + flip, 0.56), 0.10);
        res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
      } else if (uActivity == 3) {
        vec3 np = q - vec3(-0.30, -0.42, 0.54);
        np.yz = rot2(0.22) * np.yz;
        float pad = sdRoundBox(np, vec3(0.19, 0.135, 0.022), 0.016);
        res = opU(res, vec2(pad * sMin, 3.0));
        vec3 sc = (uStatic == 1) ? vec3(0.0) : vec3(sin(t * 14.0) * 0.05, cos(t * 11.0) * 0.035, 0.0);
        vec3 pp = q - (vec3(0.18, -0.30, 0.58) + sc);
        pp.xy = rot2(-0.72) * pp.xy;
        float pencil = sdCapsule(pp, vec3(-0.23, 0.0, 0.0), vec3(0.23, 0.0, 0.0), 0.046);
        res = opU(res, vec2(pencil * sMin, 6.0));
        float hand = sdSphere(q - (vec3(0.26, -0.25, 0.56) + sc * 0.8), 0.10);
        res = opU(res, vec2(hand * sMin, 7.0));
      } else if (uActivity == 4) {
        float lift = (uStatic == 1) ? 0.04 : sin(t * 5.2) * 0.12;
        float hL = sdSphere(q - vec3(-0.74, 0.08 + lift, 0.18), 0.12);
        float hR = sdSphere(q - vec3( 0.74, 0.08 + lift, 0.18), 0.12);
        res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
      } else if (uActivity == 5) {
        vec3 tp = q - vec3(0.46, 0.04, 0.44);
        tp.xy = rot2(0.32 + ((uStatic == 1) ? 0.0 : sin(t * 2.6) * 0.25)) * tp.xy;
        float tube = sdRoundCone(tp, vec3(-0.18, 0.0, 0.0), vec3(0.28, 0.0, 0.0), 0.055, 0.095);
        float lens = sdEllipsoid(tp - vec3(0.29, 0.0, 0.0), vec3(0.03, 0.09, 0.09));
        res = opU(res, vec2(tube * sMin, 5.0));
        res = opU(res, vec2(lens * sMin, 3.0));
        float hand = sdSphere(q - vec3(0.44, -0.10, 0.45), 0.105);
        res = opU(res, vec2(hand * sMin, 7.0));
      } else if (uActivity == 6) {
        vec3 wp = q - vec3(0.66, 0.26, 0.22);
        wp.xy = rot2((uStatic == 1) ? 0.18 : sin(t * 6.5) * 0.35) * wp.xy;
        float hand = sdSphere(wp - vec3(0.05, 0.08, 0.0), 0.125);
        res = opU(res, vec2(hand * sMin, 7.0));
      } else if (uActivity == 7) {
        vec3 sp = q - vec3(0.56, 0.62 + ((uStatic == 1) ? 0.0 : sin(t * 4.2) * 0.03), 0.24);
        float bub = sdRoundBox(sp, vec3(0.18, 0.10, 0.04), 0.09);
        float tail = sdSphere(sp - vec3(-0.12, -0.14, 0.0), 0.055);
        res = opU(res, vec2(smin(bub, tail, 0.05) * sMin, 3.0));
        float gL = (uStatic == 1) ? 0.0 : max(0.0, sin(t * 5.8)) * 0.14;
        float gR = (uStatic == 1) ? 0.0 : max(0.0, -sin(t * 5.8)) * 0.14;
        float hL = sdSphere(q - vec3(-0.62, -0.22 + gL, 0.32), 0.11);
        float hR = sdSphere(q - vec3( 0.62, -0.22 + gR, 0.32), 0.11);
        res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
      } else if (uActivity == 8) {
        float sq = (uStatic == 1) ? 0.65 : (0.5 + 0.5 * sin(t * 3.8));
        float hx = mix(0.76, 0.58, sq);
        float hL = sdSphere(q - vec3(-hx, -0.05, 0.22), 0.12);
        float hR = sdSphere(q - vec3( hx, -0.05, 0.22), 0.12);
        res = opU(res, vec2(min(hL, hR) * sMin, 7.0));
      }
    }
  }

  if (uMini == 0) {
    if (uState == 5) {
      vec3 sp = p - vec3(0.68, 0.62 + ((uStatic == 1) ? 0.0 : sin(t * 3.0) * 0.04), 0.25);
      sp.xz = rot2((uStatic == 1) ? 0.2 : t * 1.4) * sp.xz;
      float pulse = (uStatic == 1) ? 1.0 : (0.85 + 0.20 * sin(t * 3.6));
      sp /= pulse;
      float s1 = sdEllipsoid(sp, vec3(0.16, 0.048, 0.055));
      float s2 = sdEllipsoid(sp, vec3(0.048, 0.16, 0.055));
      float s3 = sdEllipsoid(sp, vec3(0.055, 0.055, 0.12));
      res = opU(res, vec2(smin(min(s1, s2), s3, 0.03) * pulse, 8.0));
    } else if (uState == 8) {
      vec3 dp = p - vec3(0.66, 0.56 - ((uStatic == 1) ? 0.0 : abs(sin(t * 2.5)) * 0.07), 0.26);
      float drop = sdRoundCone(dp, vec3(0.0, -0.06, 0.0), vec3(0.0, 0.14, 0.0), 0.095, 0.018);
      res = opU(res, vec2(drop, 9.0));
    } else if (uState == 7) {
      vec3 zp = p - vec3(0.64, 0.56 + ((uStatic == 1) ? 0.0 : sin(t * 1.4) * 0.05), 0.25);
      float z1 = sdCapsule(zp, vec3(-0.09,  0.09, 0.0), vec3( 0.09,  0.09, 0.0), 0.028);
      float z2 = sdCapsule(zp, vec3( 0.09,  0.09, 0.0), vec3(-0.09, -0.09, 0.0), 0.028);
      float z3 = sdCapsule(zp, vec3(-0.09, -0.09, 0.0), vec3( 0.09, -0.09, 0.0), 0.028);
      res = opU(res, vec2(min(z1, min(z2, z3)), 10.0));
    }
  }

  return res;
}

vec3 calcNormal(vec3 p, AnimRig rig) {
  vec2 e = vec2(0.0024, -0.0024);
  return normalize(
    e.xyy * mapScene(p + e.xyy, rig).x +
    e.yyx * mapScene(p + e.yyx, rig).x +
    e.yxy * mapScene(p + e.yxy, rig).x +
    e.xxx * mapScene(p + e.xxx, rig).x
  );
}

vec3 calcPlushGrad(vec3 p, AnimRig rig) {
  vec2 e = vec2(0.004, -0.004);
  return normalize(
    e.xyy * sdPlushOnly(p + e.xyy, rig) +
    e.yyx * sdPlushOnly(p + e.yyx, rig) +
    e.yxy * sdPlushOnly(p + e.yxy, rig) +
    e.xxx * sdPlushOnly(p + e.xxx, rig)
  );
}

float calcAO(vec3 pos, vec3 nor, AnimRig rig) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 4; i++) {
    float h = 0.035 + 0.075 * float(i);
    float d = mapScene(pos + h * nor, rig).x;
    occ += (h - d) * sca;
    sca *= 0.68;
  }
  return clamp(1.0 - 2.1 * occ, 0.25, 1.0);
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

  if (uQuaker > 0) {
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
  }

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
    if (uQuaker == 0 && uRole == 0) {
      vec3 sp = q - vec3(-0.56, 0.54, 0.22);
      sp.yz = rot2(0.08) * sp.yz;
      sp.xz = rot2(-0.18) * sp.xz;
      if (sp.z > 0.02) {
        float dStar = sdStar5_2D(vec2(sp.x, -sp.y), 0.132, 0.45);
        float sm = 1.0 - smoothstep(-0.008, 0.008, dStar);
        col = mix(col, vec3(0.012, 0.010, 0.018), sm * 0.96);
      }
    }
    return col * ao;
  } else if (matId == 5) {
    vec3 base = toLinear(vec3(0.16, 0.20, 0.30));
    float spec = pow(max(dot(N, H1), 0.0), 22.0);
    return (base * (0.32 + 0.82 * wrap) + vec3(0.45, 0.54, 0.72) * spec * 0.24 + vec3(0.15, 0.22, 0.38) * fres * 0.25) * ao;
  } else if (matId == 6) {
    vec3 base = toLinear((uQuaker > 0) ? vec3(0.97, 0.67, 0.30) : vec3(0.99, 0.84, 0.32));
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
  if (uQuaker > 0) {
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
  } else if (isWing) {
    col = mix(col, vec3(0.14, 0.14, 0.20), 0.16);
  }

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

  AnimRig rig = computeAnim();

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

  for (int i = 0; i < 56; i++) {
    vec3 p = ro + rd * t;
    vec2 h = mapScene(p, rig);
    if (h.y == 0.0 || h.y == 7.0) {
      if (h.x < minPlushD) {
        minPlushD = h.x;
        minPlushT = t;
      }
    }
    if (h.x < 0.0020) {
      hitMat = h.y;
      tHit = t;
      break;
    }
    t += max(h.x * 0.88, 0.0065);
    if (t > tEnd) break;
  }

  vec3 coreCol = vec3(0.0);
  float coreAlpha = 0.0;
  float grazeMask = 1.0;

  if (hitMat >= 0.0) {
    vec3 p = ro + rd * tHit;
    vec3 q = toLocal(p, rig);
    vec3 N = calcNormal(p, rig);
    vec3 V = -rd;
    float ao = calcAO(p, N, rig);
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
        vec3 eyeBase = (uQuaker == 2)
          ? toLinear(vec3(0.76, 0.30, 0.34))
          : (uState == 9 ? toLinear(vec3(0.38, 0.40, 0.48)) : vec3(0.011, 0.009, 0.024));
        float eyeSpec = pow(max(dot(eyeN, H1), 0.0), (uQuaker > 0) ? 52.0 : 28.0);
        float eyeWrap = clamp((dot(eyeN, L1) + 0.45) / 1.45, 0.0, 1.0);
        vec3 eyeCol = eyeBase * (0.55 + 0.55 * eyeWrap) + vec3(0.45, 0.52, 0.72) * eyeSpec * ((uQuaker > 0) ? 0.32 : 0.06);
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
    vec3 gN = calcPlushGrad(pNear, rig);
    vec3 gNLoc = gN;
    gNLoc.xz = rot2(-rig.yawAdd) * gNLoc.xz;
    gNLoc.yz = rot2(-rig.pitchAdd) * gNLoc.yz;
    gNLoc.xy = rot2(-rig.roll) * gNLoc.xy;
    gNLoc = normalize(gNLoc);
    vec3 L1 = normalize(vec3(-0.62, 0.82, 0.80));
    vec3 L3 = normalize(vec3( 0.48, 0.70,-0.80));
    float jitter = hash12(gl_FragCoord.xy + uFragOffset);

    float span = (hitMat >= 0.0) ? min(0.09, furLen * 1.25) : 0.26;
    float t0 = (hitMat >= 0.0) ? max(tStart, tHit - span) : max(tStart, minPlushT - span * 0.5);
    float t1 = (hitMat >= 0.0) ? tHit : min(tEnd, minPlushT + span * 0.5);
    float dt = (t1 - t0) / 8.0;

    for (int s = 0; s < 8; s++) {
      float ts = t0 + (float(s) + jitter) * dt;
      vec3 ps = ro + rd * ts;
      float dp = sdPlushOnly(ps, rig);
      if (dp > 0.0 && dp < furLen) {
        vec3 qs = toLocal(ps, rig);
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
  readonly uRole: WebGLUniformLocation | null;
  readonly uMini: WebGLUniformLocation | null;
  readonly uStatic: WebGLUniformLocation | null;
  readonly uLightBg: WebGLUniformLocation | null;
  readonly uBaseCol: WebGLUniformLocation | null;
  readonly uFragOffset: WebGLUniformLocation | null;
}

interface MountedAvatar {
  readonly canvas: HTMLCanvasElement;
  spec: Mongle3DSpec;
  visible: boolean;
  lastRenderedAt: number;
  staticKey: string | null;
  ctx: CanvasRenderingContext2D | null | undefined;
  tier: BudgetTier;
}

type GlSurface = HTMLCanvasElement | OffscreenCanvas;

interface SharedEngine {
  surface: GlSurface;
  gl: WebGL2RenderingContext;
  uniforms: Uniforms;
  /** OffscreenCanvas 면 한 묶음을 `transferToImageBitmap()` 한 번으로 떠서 모든 아바타 캔버스에 나눠 붙인다. */
  bitmapSnapshot: boolean;
  /** 아틀라스가 필요한 크기보다 크게 남아 있기 시작한 시각 — 잠깐의 큰 묶음 뒤에 바로 줄였다 늘리는 재할당을 막는다. */
  oversizedSince: number | null;
}

/** 한 번 그린 모습 — 같은 모습(사양+시각+해상도)의 아바타는 이 결과 하나를 함께 복사한다. */
interface DrawJob {
  readonly key: string;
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
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        let becameVisible = false;
        for (const item of entries) {
          const target = mounted.get(item.target as HTMLCanvasElement);
          if (!target) continue;
          const next = item.isIntersecting;
          if (next && !target.visible) becameVisible = true;
          target.visible = next;
        }
        if (becameVisible) scheduleLoop();
      },
      { rootMargin: "64px" },
    );
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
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

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    engineUnavailable = true;
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    engineUnavailable = true;
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    engineUnavailable = true;
    return null;
  }

  gl.useProgram(program);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.enable(gl.SCISSOR_TEST);
  gl.clearColor(0, 0, 0, 0);

  surface.addEventListener("webglcontextlost", (event: Event) => {
    event.preventDefault();
    engine = null;
    stopLoop();
  });
  surface.addEventListener("webglcontextrestored", () => {
    engine = null;
    invalidateAllStatic();
  });

  const uniforms: Uniforms = {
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
    uRole: gl.getUniformLocation(program, "uRole"),
    uMini: gl.getUniformLocation(program, "uMini"),
    uStatic: gl.getUniformLocation(program, "uStatic"),
    uLightBg: gl.getUniformLocation(program, "uLightBg"),
    uBaseCol: gl.getUniformLocation(program, "uBaseCol"),
    uFragOffset: gl.getUniformLocation(program, "uFragOffset"),
  };

  engine = { surface, gl, uniforms, bitmapSnapshot, oversizedSince: null };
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

function resolveDrawParams(spec: Mongle3DSpec, frozen: boolean, time: number, lightBg: boolean, fuzz: number): DrawParams {
  return {
    time,
    tempo: spec.tempo,
    phase: spec.baseId * 1.73,
    fuzz,
    shape: spec.quaker ? 10 : SHAPE_CODE[spec.shape],
    quaker: spec.quaker ? QUAKER_CODE[spec.quaker] : 0,
    state: STATE_CODE[spec.state],
    activity: spec.activity ? ACTIVITY_CODE[spec.activity] : 0,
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
  return `${res}|${p.time}|${p.tempo}|${p.phase}|${p.fuzz}|${p.shape}|${p.quaker}|${p.state}|${p.activity}|${p.role}|${p.mini}|${p.frozen}|${p.lightBg}|${p.color.join(",")}`;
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

function applyUniforms(gl: WebGL2RenderingContext, uniforms: Uniforms, p: DrawParams): void {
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
  gl.uniform1i(uniforms.uRole, p.role);
  gl.uniform1i(uniforms.uMini, p.mini);
  gl.uniform1i(uniforms.uStatic, p.frozen);
  gl.uniform1i(uniforms.uLightBg, p.lightBg);
  gl.uniform3f(uniforms.uBaseCol, p.color[0], p.color[1], p.color[2]);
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
  const { gl, uniforms } = activeEngine;
  for (const batch of planAtlasBatches(jobs.map((job) => job.res))) {
    fitSurface(activeEngine, batch.width, batch.height, now);
    const surfaceHeight = activeEngine.surface.height;
    for (const slot of batch.slots) {
      const job = jobs[slot.index];
      if (!job) continue;
      const vpY = surfaceHeight - slot.y - job.res;
      gl.viewport(slot.x, vpY, job.res, job.res);
      gl.scissor(slot.x, vpY, job.res, job.res);
      gl.clear(gl.COLOR_BUFFER_BIT);
      applyUniforms(gl, uniforms, job.params);
      // 예전 단일 캔버스(좌하단 원점, 320px)에서와 똑같은 gl_FragCoord 로 털 지터를 계산해 픽셀을 그대로 둔다.
      gl.uniform2f(uniforms.uFragOffset, -slot.x, MAX_GL_SIZE - job.res - vpY);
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
  if (!activeEngine) return;

  const elapsedSec = (now - startTime) * 0.001;
  const lightBg = isLightTheme();
  const fuzz = currentAvatarFuzz();
  const stepped = isSteppedMotion();

  const jobs = new Map<string, DrawJob>();
  const enqueue = (entry: MountedAvatar, frozen: boolean, time: number) => {
    entry.tier = frozen ? "frozen" : isActiveSpec(entry.spec) ? "active" : "idle";
    const res = resolveCanvasResolution(entry.spec.size);
    const params = resolveDrawParams(entry.spec, frozen, time, lightBg, fuzz);
    const key = drawKey(res, params);
    const job = jobs.get(key);
    if (job) job.targets.push(entry);
    else jobs.set(key, { key, res, params, targets: [entry] });
  };

  const plain: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };
  const anchored: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };

  for (const entry of mounted.values()) {
    if (!entry.visible) continue;
    const frozen = isMotionFrozenFor(entry.spec, stepped);
    if (frozen) {
      const key = staticSignature(entry.spec, lightBg, fuzz);
      if (entry.staticKey !== key) {
        enqueue(entry, true, 0);
        entry.staticKey = key;
        entry.lastRenderedAt = now;
      }
      continue;
    }

    const pacing = framePacingFor(entry.spec, stepped);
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
    enqueue(entry, false, elapsedSec);
    entry.lastRenderedAt = entryNow;
    entry.staticKey = null;
    next.gate = Math.min(next.gate, pacing.gate + (entryNow - now));
    next.target = Math.min(next.target, pacing.period + (entryNow - now));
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

/** 캔버스를 공용 3D 플러시 렌더러에 등록하거나 사양을 갱신한다. */
export function mountMongle3DCanvas(canvas: HTMLCanvasElement, spec: Mongle3DSpec): () => void {
  ensureDocumentObservers();
  const entry: MountedAvatar = {
    canvas,
    spec,
    visible: true,
    lastRenderedAt: 0,
    staticKey: null,
    ctx: undefined,
    tier: "idle",
  };
  mounted.set(canvas, entry);
  intersectionObserver?.observe(canvas);
  scheduleLoop();
  return () => {
    intersectionObserver?.unobserve(canvas);
    mounted.delete(canvas);
    if (mounted.size === 0) stopLoop();
  };
}

export function updateMongle3DCanvas(canvas: HTMLCanvasElement, spec: Mongle3DSpec): void {
  const entry = mounted.get(canvas);
  if (!entry) return;
  entry.spec = spec;
  entry.staticKey = null;
  scheduleLoop();
}
