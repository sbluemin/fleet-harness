import type { WorldAdmiralCape, WorldAdmiralHat } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { EffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { EXPLORER_BRIM } from "./surface-values.js";

/** 제독과 걸어 다니는 몸이 쓰는 모자 번호. */
export const ADMIRAL_HAT_CODE: Readonly<Record<WorldAdmiralHat, number>> = {
  admiral: 0,
  crown: 1,
  explorer: 2,
  none: 3,
  flower_crown: 4,
};

export const ADMIRAL_CAPE_CODE: Readonly<Record<WorldAdmiralCape, number>> = {
  starlight: 0,
  hero: 1,
  forest: 2,
  none: 3,
  aurora: 4,
};

/** 몽글이·퀘이커의 작은 아바타가 쓰는 모자 번호. */
export const MONGLE_HAT_CODE: Readonly<Record<Exclude<EffectiveCommodoreHat, null>, number>> = {
  admiral: 0,
  crown: 1,
  explorer: 2,
  none: 3,
  flower_crown: 4,
  santa: 6,
};

export function resolveMongleHatCode(hat: EffectiveCommodoreHat | null | undefined): number {
  if (!hat) return -1;
  return MONGLE_HAT_CODE[hat] ?? -1;
}

/** 몽글이·퀘이커의 작은 아바타가 쓰는 선물 모자와 산타 모자. */
export const PORTRAIT_HATS_GLSL = /* glsl */ `
vec2 foldAvatarPetal(vec2 p) {
  const vec2 n72 = vec2(-0.9510565, 0.3090170);
  const vec2 n36 = vec2(-0.5877853, 0.8090170);
  p.y = abs(p.y);
  p -= 2.0 * max(dot(p, n72), 0.0) * n72;
  p.y = abs(p.y);
  return p - 2.0 * max(dot(p, n36), 0.0) * n36;
}

vec2 mapAvatarHats(vec2 res, vec3 hatOrigin, float sMin, int hatCode) {
  if (hatCode == 0) {
    vec3 cp = hatOrigin;
    cp.yz = rot2(-0.14) * cp.yz;

    vec2 bandXZ = cp.xz / vec2(0.410, 0.390);
    float rBand = (length(bandXZ) - 1.0) * 0.390;
    float hBand = abs(cp.y - 0.012) - 0.072;
    float band = length(max(vec2(rBand, hBand), 0.0)) + min(max(rBand, hBand), 0.0) - 0.022;

    float crownBase = sdEllipsoid(cp - vec3(0.0, 0.098, -0.01), vec3(0.455, 0.095, 0.432));
    float crownTop = smin(
      sdEllipsoid(cp - vec3(0.0, 0.188, -0.02), vec3(0.555, 0.140, 0.500)),
      sdEllipsoid(cp - vec3(0.0, 0.228,  0.20), vec3(0.275, 0.105, 0.235)),
      0.095
    );
    float crown = smin(crownBase, crownTop, 0.065);
    res = opU(res, vec2(crown * sMin, 3.0));
    res = opU(res, vec2(band * sMin, 5.0));

    vec3 vp = cp - vec3(0.0, -0.052, 0.265);
    vp.yz = rot2(0.19) * vp.yz;
    float visorArch = 0.18 * vp.x * vp.x;
    float visor = sdEllipsoid(vec3(vp.x, vp.y + visorArch, vp.z), vec3(0.361, 0.026, 0.251)) * 0.85 - 0.0034;
    res = opU(res, vec2(visor * sMin, 2.0));

    vec3 ap = cp - vec3(0.0, 0.034, 0.420);
    float ancShaft = sdCapsule(ap, vec3(0.0, -0.044, 0.0), vec3(0.0, 0.042, 0.0), 0.012);
    float ancCross = sdCapsule(ap, vec3(-0.036, 0.020, 0.0), vec3(0.036, 0.020, 0.0), 0.010);
    float ancRing = sdSphere(ap - vec3(0.0, 0.050, 0.0), 0.014);
    float flukeX = clamp(ap.x, -0.042, 0.042);
    float flukeY = -0.044 + (flukeX * flukeX) * 14.0;
    float ancFluke = length(ap - vec3(flukeX, flukeY, 0.0)) - 0.011;
    float anc = min(min(ancShaft, ancCross), min(ancRing, ancFluke));

    vec3 side = vec3(abs(cp.x), cp.yz);
    vec2 dir = side.xz / vec2(0.437, 0.418);
    dir *= inversesqrt(max(dot(dir, dir), 1e-8));
    const vec2 endDir = vec2(sin(1.02), cos(1.02));
    if (dir.y < endDir.y) dir = endDir;
    vec3 cordPt = vec3(dir.x * 0.437, -0.020 - 0.016 * dir.y, dir.y * 0.418);
    vec3 buttonPt = vec3(endDir.x * 0.437, -0.020 - 0.016 * endDir.y, endDir.y * 0.418);
    float cord = length(side - cordPt) - 0.015;
    float buttons = sdSphere(side - buttonPt, 0.024);
    res = opU(res, vec2(min(anc, min(cord, buttons)) * sMin, 4.0));
  } else if (hatCode == 1) {
    vec3 crp = hatOrigin - vec3(0.0, 0.02, 0.0);
    crp.yz = rot2(-0.10) * crp.yz;
    float band = sdEllipsoid(crp - vec3(0.0, 0.03, 0.0), vec3(0.36, 0.11, 0.34));
    float rim = sdEllipsoid(crp - vec3(0.0, -0.05, 0.0), vec3(0.39, 0.055, 0.37));
    vec3 sp = crp;
    sp.xz = foldAvatarPetal(sp.xz);
    float spike = sdRoundCone(sp, vec3(0.30, 0.05, 0.0), vec3(0.34, 0.27, 0.0), 0.075, 0.027);
    float orb = sdSphere(sp - vec3(0.34, 0.30, 0.0), 0.042);
    res = opU(res, vec2(min(min(band, rim), spike) * sMin, 4.0));
    res = opU(res, vec2(orb * sMin, 6.0));
  } else if (hatCode == 2) {
    vec3 epHat = hatOrigin - vec3(0.0, 0.01, 0.0);
    epHat.yz = rot2(-0.12) * epHat.yz;
    float brim = sdEllipsoid(epHat - vec3(0.0, -0.04, 0.02), ${EXPLORER_BRIM.portrait});
    float dome = sdEllipsoid(epHat - vec3(0.0, 0.14, 0.0), vec3(0.39, 0.23, 0.37));
    float leather = smin(brim, dome, 0.045);
    res = opU(res, vec2(leather * sMin, 11.0));
    float hatBand = sdEllipsoid(epHat - vec3(0.0, 0.025, 0.0), vec3(0.415, 0.052, 0.395));
    res = opU(res, vec2(hatBand * sMin, 4.0));
    vec3 fp = epHat - vec3(0.36, 0.21, -0.04);
    fp.xy = rot2(-0.48) * fp.xy;
    float feather = sdEllipsoid(fp, vec3(0.045, 0.19, 0.085));
    res = opU(res, vec2(feather * sMin, 3.0));
  } else if (hatCode == 4) {
    vec3 fp = hatOrigin - vec3(0.0, 0.005, 0.0);
    fp.yz = rot2(-0.14) * fp.yz;
    float aFl = atan(fp.z, fp.x);
    float rEll = length(fp.xz / vec2(1.03, 0.96));
    float vineWaveY = sin(aFl * 8.0) * 0.011;
    float vineWaveR = cos(aFl * 8.0) * 0.007;
    vec2 qTorus = vec2(rEll - (0.318 + vineWaveR), fp.y - (0.012 + vineWaveY));
    float vine = (length(qTorus) - 0.026) * 0.85;
    res = opU(res, vec2(vine * sMin, 13.0));

    float sector = 0.7853982;
    float flIdxF = floor((aFl + 3.1415926) / sector);
    float isAlt = mod(flIdxF, 2.0);
    float seg = mod(aFl + 3.1415926, sector) - sector * 0.5;
    float rLocal = length(fp.xz);
    vec3 sf = vec3(cos(seg) * rLocal, fp.y, sin(seg) * rLocal);
    float flScale = mix(1.0, 0.82, isAlt);
    float flRad = mix(0.352, 0.340, isAlt);
    float flY = mix(0.044, 0.022, isAlt);
    vec3 fc = (sf - vec3(flRad, flY, 0.0)) / flScale;
    fc.xy = rot2(-0.34) * fc.xy;
    vec3 pf = vec3(fc.x, foldAvatarPetal(fc.yz));
    pf.x -= pf.y * pf.y * 1.9;
    float petals = sdEllipsoid(pf - vec3(0.006, 0.038, 0.0), vec3(0.020, 0.036, 0.029)) * flScale * 0.82;
    float bud = sdSphere(fc - vec3(0.024, 0.0, 0.0), 0.023) * flScale;

    vec3 sl = sf;
    sl.xz = rot2(sector * 0.5) * vec2(sf.x, abs(sf.z));
    vec3 lf = sl - vec3(0.334, 0.022, 0.0);
    lf.xy = rot2(-0.28) * lf.xy;
    float leaf = sdEllipsoid(lf, vec3(0.020, 0.020, 0.060)) * 0.82;
    res = opU(res, vec2(petals * sMin, 14.0));
    res = opU(res, vec2(bud * sMin, 4.0));
    res = opU(res, vec2(leaf * sMin, 12.0));
  }
  return res;
}

vec2 mapAvatarSantaHat(vec2 res, vec3 hatOrigin, float sMin, float t) {
  vec3 sp = hatOrigin;
  sp.yz = rot2(-0.14) * sp.yz;
  sp.xy = rot2(-0.08) * sp.xy;

  float rEll = length(sp.xz / vec2(0.365, 0.345));
  float aTrim = atan(sp.z, rEll > 1e-5 ? sp.x : 1.0);
  float puff = (sin(aTrim * 8.0) * 0.008 + cos(aTrim * 5.0 + 1.1) * 0.006) * min(rEll, 1.0);
  vec2 qTrim = vec2(max((rEll - 1.0) * 0.355, -0.060), sp.y - 0.015 - puff * 0.22);
  float trimRing = (length(qTrim) - (0.094 + puff * 0.62)) * 0.84;

  float sway = (uStatic == 1) ? 0.0 : sin(t * 2.4) * 0.016;
  vec3 peak = vec3(0.11 + sway * 0.4, 0.367, -0.04);
  vec3 tip = vec3(0.40 + sway, 0.23, -0.10);
  float coneLower = sdRoundCone(sp, vec3(0.0, 0.04, 0.0), peak, 0.335, 0.174);
  float coneTail = sdRoundCone(sp, peak, tip, 0.152, 0.062);
  float cone = max(smin(coneLower, coneTail, 0.118), 0.015 - sp.y);

  vec3 pomPos = vec3(0.45 + sway * 1.25, 0.19, -0.11);
  vec3 dp = sp - pomPos;
  vec3 dp2 = dp * dp;
  float r2 = dot(dp, dp);
  float puff6 = dot(dp2, dp2) / max(r2 * r2, 1e-6);
  float pom = sqrt(r2) - (0.101 + 0.012 * puff6);

  res = opU(res, vec2(cone * sMin, 17.0));
  res = opU(res, vec2(min(trimRing, pom) * sMin, 18.0));
  return res;
}
`;

/** 눈 오는 날의 산타 모자. 모양은 작은 아바타와 같고, 걸을 때 함께 흔들린다. */
export const ACTOR_SANTA_HAT_GLSL = /* glsl */ `// 눈 날씨 사령관 전용 산타 모자(mId == 17: 진홍 벨벳 고깔, mId == 18: 푹신한 흰 털 테두리·방울):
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
}`;

/** 선물 모자가 없는 퀘이커 사령관의 기본 모자. 아바타는 흰 제독모, 걸어 다니는 몸은 약모를 쓴다. */
export const QUAKER_DEFAULT_CAP_GLSL = {
  portrait: /* glsl */ `  vec3 cp = pq - vec3(0.0, 0.41, 0.0);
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
  res = opU(res, vec2(dBrass * sMin, 4.0));`,
  actor: /* glsl */ `// 진급 퀘이커 사령관 전용 약모(Garrison / Side Cap — uHat == 5):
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
}`,
} as const;

/**
 * 제독 4종 착용 모자(`admiral`, `crown`, `explorer`, `flower_crown`) 공용 3D SDF GLSL 조각.
 *
 * `actor-glsl.ts`(더 월드·컴패니언)와 `admiral-glsl.ts`(콘솔 제독 아바타)가 공유한다.
 * 납작한 타원체(바이저·챙·깃털·테두리)는 바깥 영역에서 `sdEllipsoid`가 거리를 과소평가해
 * 호버 아웃라인이나 후광에 띠·줄무늬 아티팩트가 생기므로, 바운딩 박스 하한(`sdFlatEllipsoid`)으로
 * 표면 형상은 그대로 유지하면서 원거리 거리를 보정한다.
 */
export const ADMIRAL_HATS_SDF_GLSL = /* glsl */ `
float sdFlatEllipsoid(vec3 p, vec3 r) {
  float d = sdEllipsoid(p, r);
  return (d > 0.0) ? max(d, length(max(abs(p) - r, 0.0))) : d;
}

// 왕관 꼭지와 꽃잎의 5회 대칭: 72°, 36° 축에 차례로 접어 각도 변환 없이 가장 가까운 한 조각만 계산한다.
vec2 foldPetal(vec2 p) {
  const vec2 n72 = vec2(-0.9510565, 0.3090170);
  const vec2 n36 = vec2(-0.5877853, 0.8090170);
  p.y = abs(p.y);
  p -= 2.0 * max(dot(p, n72), 0.0) * n72;
  p.y = abs(p.y);
  return p - 2.0 * max(dot(p, n36), 0.0) * n36;
}

vec2 mapAdmiralHats(vec2 res, vec3 hatOrigin, float hb, float sMin, int hatCode) {
  if (hatCode == 0) {
    // 해군 제독모 (Admiral Cap)
    vec3 cp = hatOrigin - vec3(0.0, hb, 0.0);
    cp.yz = rot2(-0.14 - hb * 0.65) * cp.yz;

    // 남색 밴드: 위아래가 오목하게 파이지 않는 직립 타원 원통으로 크라운·챙을 자연스럽게 연결
    vec2 bandXZ = cp.xz / vec2(0.410, 0.390);
    float rBand = (length(bandXZ) - 1.0) * 0.390;
    float hBand = abs(cp.y - 0.012) - 0.072;
    float band = length(max(vec2(rBand, hBand), 0.0)) + min(max(rBand, hBand), 0.0) - 0.022;

    // 흰 크라운: 밴드 상단에 밀착된 칼라에서 부드럽게 퍼지는 제독모 실루엣
    float crownBase = sdFlatEllipsoid(cp - vec3(0.0, 0.098, -0.01), vec3(0.455, 0.095, 0.432));
    float crownTop = smin(
      sdEllipsoid(cp - vec3(0.0, 0.188, -0.02), vec3(0.555, 0.140, 0.500)),
      sdEllipsoid(cp - vec3(0.0, 0.228,  0.20), vec3(0.275, 0.105, 0.235)),
      0.095
    );
    float crown = smin(crownBase, crownTop, 0.065);
    res = opU(res, vec2(crown * sMin, 3.0));
    res = opU(res, vec2(band * sMin, 5.0));

    // 챙(바이저): 남색 밴드 하단 전면에서 자연스럽게 이어지며 좌우로 완만히 휘어지는 곡면 챙
    vec3 vp = cp - vec3(0.0, -0.052, 0.265);
    vp.yz = rot2(0.19) * vp.yz;
    float visorArch = 0.18 * vp.x * vp.x;
    float visor = sdFlatEllipsoid(vec3(vp.x, vp.y + visorArch, vp.z), vec3(0.361, 0.026, 0.251)) * 0.85 - 0.0034;
    res = opU(res, vec2(visor * sMin, 2.0));

    // 전면 금색 닻 휘장: 세로축·가로대·상단 고리·하단 곡면 닻날
    vec3 ap = cp - vec3(0.0, 0.034, 0.420);
    float ancShaft = sdCapsule(ap, vec3(0.0, -0.044, 0.0), vec3(0.0, 0.042, 0.0), 0.012);
    float ancCross = sdCapsule(ap, vec3(-0.036, 0.020, 0.0), vec3(0.036, 0.020, 0.0), 0.010);
    float ancRing = sdSphere(ap - vec3(0.0, 0.050, 0.0), 0.014);
    float flukeX = clamp(ap.x, -0.042, 0.042);
    float flukeY = -0.044 + (flukeX * flukeX) * 14.0;
    float ancFluke = length(ap - vec3(flukeX, flukeY, 0.0)) - 0.011;
    float anc = min(min(ancShaft, ancCross), min(ancRing, ancFluke));

    // 남색 밴드 전면 곡면을 따라 밀착된 곡면 금줄(관통 돌기 제거) + 양측 금단추
    vec3 side = vec3(abs(cp.x), cp.yz);
    vec2 dir = side.xz / vec2(0.437, 0.418);
    dir *= inversesqrt(max(dot(dir, dir), 1e-8));
    const vec2 endDir = vec2(sin(1.02), cos(1.02));
    if (dir.y < endDir.y) dir = endDir;
    vec3 cordPt = vec3(dir.x * 0.437, -0.020 - 0.016 * dir.y, dir.y * 0.418);
    vec3 buttonPt = vec3(endDir.x * 0.437, -0.020 - 0.016 * endDir.y, endDir.y * 0.418);
    float cord = length(side - cordPt) - 0.015;
    float buttons = sdSphere(side - buttonPt, 0.024);
    res = opU(res, vec2(min(anc, min(cord, buttons)) * sMin, 4.0));
  } else if (hatCode == 1) {
    // 황금 왕관 (Crown + 2차 바운스)
    vec3 crp = hatOrigin - vec3(0.0, 0.02 + hb, 0.0);
    crp.yz = rot2(-0.10 - hb * 0.65) * crp.yz;
    float band = sdEllipsoid(crp - vec3(0.0, 0.03, 0.0), vec3(0.36, 0.11, 0.34));
    float rim = sdFlatEllipsoid(crp - vec3(0.0, -0.05, 0.0), vec3(0.39, 0.055, 0.37));
    vec3 sp = crp;
    sp.xz = foldPetal(sp.xz);
    float spike = sdRoundCone(sp, vec3(0.30, 0.05, 0.0), vec3(0.34, 0.27, 0.0), 0.075, 0.027);
    float orb = sdSphere(sp - vec3(0.34, 0.30, 0.0), 0.042);
    res = opU(res, vec2(min(min(band, rim), spike) * sMin, 4.0));
    res = opU(res, vec2(orb * sMin, 6.0));
  } else if (hatCode == 2) {
    // 탐험가 챙모자 (Explorer Hat + 2차 바운스)
    vec3 epHat = hatOrigin - vec3(0.0, 0.01 + hb, 0.0);
    epHat.yz = rot2(-0.12 - hb * 0.65) * epHat.yz;
    float brim = sdFlatEllipsoid(epHat - vec3(0.0, -0.04, 0.02), ${EXPLORER_BRIM.actor});
    float dome = sdEllipsoid(epHat - vec3(0.0, 0.14, 0.0), vec3(0.39, 0.23, 0.37));
    float leather = smin(brim, dome, 0.045);
    res = opU(res, vec2(leather * sMin, 8.0));
    float hatBand = sdFlatEllipsoid(epHat - vec3(0.0, 0.025, 0.0), vec3(0.415, 0.052, 0.395));
    res = opU(res, vec2(hatBand * sMin, 4.0));
    vec3 fp = epHat - vec3(0.36, 0.21, -0.04);
    fp.xy = rot2(-0.48 - hb * 1.1) * fp.xy;
    float feather = sdFlatEllipsoid(fp, vec3(0.045, 0.19, 0.085));
    res = opU(res, vec2(feather * sMin, 3.0));
  } else if (hatCode == 4) {
    // 지브리 들꽃 화관 (Flower Crown: 머리 곡면에 밀착된 슬림 덩굴 리스 + 8송이 다층 파스텔 들꽃·잔잎)
    vec3 fp = hatOrigin - vec3(0.0, 0.005 + hb, 0.0);
    fp.yz = rot2(-0.14 - hb * 0.65) * fp.yz;
    float aFl = atan(fp.z, fp.x);
    float rEll = length(fp.xz / vec2(1.03, 0.96));
    float vineWaveY = sin(aFl * 8.0) * 0.011;
    float vineWaveR = cos(aFl * 8.0) * 0.007;
    vec2 qTorus = vec2(rEll - (0.318 + vineWaveR), fp.y - (0.012 + vineWaveY));
    float vine = (length(qTorus) - 0.026) * 0.85;
    res = opU(res, vec2(vine * sMin, 13.0));

    float sector = 0.7853982;
    float flIdxF = floor((aFl + 3.1415926) / sector);
    float isAlt = mod(flIdxF, 2.0);
    float seg = mod(aFl + 3.1415926, sector) - sector * 0.5;
    float rLocal = length(fp.xz);
    vec3 sf = vec3(cos(seg) * rLocal, fp.y, sin(seg) * rLocal);
    float flScale = mix(1.0, 0.82, isAlt);
    float flRad = mix(0.352, 0.340, isAlt);
    float flY = mix(0.044, 0.022, isAlt);
    vec3 fc = (sf - vec3(flRad, flY, 0.0)) / flScale;
    fc.xy = rot2(-0.34) * fc.xy;
    vec3 pf = vec3(fc.x, foldPetal(fc.yz));
    pf.x -= pf.y * pf.y * 1.9;
    float petals = sdEllipsoid(pf - vec3(0.006, 0.038, 0.0), vec3(0.020, 0.036, 0.029)) * flScale * 0.82;
    float bud = sdSphere(fc - vec3(0.024, 0.0, 0.0), 0.023) * flScale;

    vec3 sl = sf;
    sl.xz = rot2(sector * 0.5) * vec2(sf.x, abs(sf.z));
    vec3 lf = sl - vec3(0.334, 0.022, 0.0);
    lf.xy = rot2(-0.28) * lf.xy;
    float leaf = sdFlatEllipsoid(lf, vec3(0.020, 0.020, 0.060)) * 0.82;
    res = opU(res, vec2(petals * sMin, 14.0));
    res = opU(res, vec2(bud * sMin, 4.0));
    res = opU(res, vec2(leaf * sMin, 12.0));
  }
  return res;
}
`;
