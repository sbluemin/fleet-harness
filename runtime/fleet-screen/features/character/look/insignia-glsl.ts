/**
 * 누구인지 알려 주는 표식. 작은 아바타와 걸어 다니는 몸이 같은 것을 쓴다.
 * 셰이더에는 `uQuaker`(1=토리, 2=보리, 3=도리)와 SDF 기본 함수, `opU`, `toLinear`가 먼저 있어야 한다.
 */

/** 진급 퀘이커 사령관의 약모. 선물 모자가 없으면 어디서나 이 모자를 쓴다. 천은 재질 15, 장식은 16과 4다. */
export const QUAKER_CAP_GLSL = /* glsl */ `// 진급 퀘이커 사령관 전용 약모(Garrison / Side Cap — uHat == 5):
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
}`;

/** 토리의 잎, 보리의 로제트, 도리의 스카프. 선물 모자를 써도 남는다. */
export const QUAKER_INSIGNIA_GLSL = /* glsl */ `// 진급 퀘이커 3종 상시 개별 휘장(목·가슴 영역에 배치해 들꽃 화관 등 모든 선물 모자·우산과 무충돌).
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
}`;

export const QUAKER_CLOTH_GLSL = /* glsl */ `// 약모와 휘장의 천 색. grain은 가까이에서만 보이는 짧은 결이다.
vec3 quakerWeave(int mId) { return mId == 15 ? vec3(42.0, 56.0, 32.0) : vec3(32.0, 62.0, 32.0); }

vec3 quakerClothColor(int mId, vec3 q, float wrap, float rim, float spec, float grain) {
  if (mId == 15) {
    // 토리 딥포레스트 · 보리 플럼버건디 · 도리 더스크세룰리안 울 펠트
    vec3 capCloth = (uQuaker == 1)
      ? vec3(0.18, 0.34, 0.30)
      : ((uQuaker == 2) ? vec3(0.38, 0.19, 0.27) : vec3(0.19, 0.31, 0.48));
    vec3 capRimTint = (uQuaker == 1)
      ? vec3(0.46, 0.72, 0.58)
      : ((uQuaker == 2) ? vec3(0.76, 0.48, 0.54) : vec3(0.50, 0.72, 0.94));
    return toLinear(capCloth) * (0.38 + 0.78 * wrap + 0.12 * grain) + toLinear(capRimTint) * rim * 0.19;
  }
  // 토리 에메랄드 잎 · 보리 진홍 로제트 · 도리 하늘빛 스카프
  float accRim = rim * 0.88;
  if (uQuaker == 1) {
    vec3 emDeep = toLinear(vec3(0.12, 0.48, 0.31));
    vec3 emLit = toLinear(vec3(0.24, 0.74, 0.48));
    return mix(emDeep, emLit, 0.35 + 0.65 * wrap) + toLinear(vec3(0.62, 0.94, 0.72)) * accRim * 0.26 + vec3(0.86, 0.96, 0.88) * spec * 0.11;
  } else if (uQuaker == 2) {
    vec3 rosDeep = toLinear(vec3(0.42, 0.10, 0.16));
    vec3 rosLit = toLinear(vec3(0.74, 0.20, 0.28));
    return mix(rosDeep, rosLit, 0.34 + 0.66 * wrap) + toLinear(vec3(0.95, 0.56, 0.60)) * accRim * 0.22;
  } else {
    vec3 skyCloth = vec3(0.28, 0.64, 0.95);
    // 스카프 끝자락 은은한 크림 스트라이프 장식
    float stripeBand = 1.0 - smoothstep(0.010, 0.025, abs(q.y + 0.595));
    skyCloth = mix(skyCloth, vec3(0.95, 0.97, 1.0), stripeBand * 0.82);
    return toLinear(skyCloth) * (0.42 + 0.72 * wrap + 0.12 * grain) + toLinear(vec3(0.76, 0.92, 1.0)) * accRim * 0.24;
  }
}`;

/** 몽글이 사령관의 금색 별 배지. 재질 4다. */
export const COMMODORE_BADGE_GLSL = /* glsl */ `vec3 toCommodoreBadge(vec3 q) {
  vec3 sp = q - vec3(-0.56, 0.54, 0.22);
  sp.yz = rot2(0.08) * sp.yz;
  sp.xz = rot2(-0.18) * sp.xz;
  return sp;
}

float sdCommodoreBadge(vec3 q) {
  return sdEllipsoid(toCommodoreBadge(q), vec3(0.185, 0.185, 0.068));
}

// 금색 원판에 파인 어두운 별.
vec3 paintCommodoreBadge(vec3 gold, vec3 q) {
  vec3 sp = toCommodoreBadge(q);
  if (sp.z <= 0.02) return gold;
  float dStar = sdStar5_2D(vec2(sp.x, -sp.y), 0.132, 0.45);
  return mix(gold, vec3(0.012, 0.010, 0.018), (1.0 - smoothstep(-0.008, 0.008, dStar)) * 0.96);
}`;
