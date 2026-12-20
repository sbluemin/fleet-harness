import type { EffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { buildFragSrc } from "./mongle-3d-glsl.js";

/**
 * 콘솔 3D 몽글 아바타(`mongle-3d-renderer.ts`)용 모자 셰이더 확장.
 *
 * `mongle-3d-glsl.ts`는 `assets/mongle` + `scripts/sync-mongle.mts`가 생성하는 모바일 공용 원천이므로
 * 직접 수정하지 않고, 콘솔 WebGL2 프래그먼트 셰이더에 `uHat` 유니폼과 선물 모자 4종·모자 벗김·산타모자
 * SDF/재질을 합성한다.
 */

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

const HAT_SDF_HELPERS_GLSL = /* glsl */ `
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
    float brim = sdEllipsoid(epHat - vec3(0.0, -0.04, 0.02), vec3(0.66, 0.055, 0.62));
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

const QUAKER_DEFAULT_CAP_BLOCK = `  vec3 cp = pq - vec3(0.0, 0.41, 0.0);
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
  res = opU(res, vec2(dBrass * sMin, 4.0));`;

const QUAKER_HAT_SWITCH_BLOCK = `  if (uHat == 6) {
    res = mapAvatarSantaHat(res, pq - vec3(0.0, 0.39, 0.0), sMin, t);
  } else if (uHat >= 0 && uHat != 3) {
    res = mapAvatarHats(res, pq - vec3(0.0, 0.41, 0.0), sMin, uHat);
  } else if (uHat < 0) {
${QUAKER_DEFAULT_CAP_BLOCK}
  }`;

const MONGLE_ROLE_BLOCK = `  vec2 res = vec2(sdMongleBody(q, uShape) * sMin, 0.0);
  if (uMini == 0) {
    if (uRole == 0) {`;

const MONGLE_HAT_AND_ROLE_BLOCK = `  vec2 res = vec2(sdMongleBody(q, uShape) * sMin, 0.0);
  if (uHat == 6) {
    float topY = shapeCrownY(uShape);
    res = mapAvatarSantaHat(res, q - vec3(0.0, topY - 0.04, 0.0), sMin, t);
  } else if (uHat >= 0 && uHat != 3) {
    float topY = shapeCrownY(uShape);
    float giftY = (uHat == 1) ? (topY + 0.01) : ((uHat == 4) ? (topY - 0.01) : (topY - 0.03));
    res = mapAvatarHats(res, q - vec3(0.0, giftY, 0.0), sMin, uHat);
  }
  if (uMini == 0) {
    if (uRole == 0 && (uHat < 0 || uHat == 3 || uHat == 6)) {`;

const EXTRA_HAT_MATERIALS_GLSL = `  } else if (matId == 11) {
    vec3 base = toLinear(vec3(0.45, 0.28, 0.16));
    float spec = pow(max(dot(N, H1), 0.0), 18.0);
    return (base * (0.34 + 0.80 * wrap) + vec3(0.75, 0.60, 0.42) * spec * 0.18 + vec3(0.32, 0.20, 0.10) * fres * 0.16) * ao;
  } else if (matId == 12) {
    vec3 base = toLinear(vec3(0.28, 0.62, 0.30));
    return (base * (0.36 + 0.78 * wrap) + vec3(0.55, 0.88, 0.50) * fres * 0.20) * ao;
  } else if (matId == 13) {
    vec3 base = toLinear(vec3(0.22, 0.48, 0.24));
    return (base * (0.36 + 0.76 * wrap) + vec3(0.42, 0.74, 0.40) * fres * 0.18) * ao;
  } else if (matId == 14) {
    vec3 base = toLinear(vec3(0.98, 0.78, 0.86));
    return (base * (0.38 + 0.78 * wrap) + vec3(1.0, 0.92, 0.96) * fres * 0.22) * ao;
  } else if (matId == 17) {
    vec3 base = toLinear(vec3(0.84, 0.12, 0.16));
    return (base * (0.32 + 0.82 * wrap) + vec3(1.0, 0.35, 0.38) * fres * 0.30) * ao;
  } else if (matId == 18) {
    vec3 base = toLinear(vec3(0.97, 0.97, 0.99));
    return (base * (0.42 + 0.72 * wrap) + vec3(1.0) * fres * 0.24) * ao;
  } else if (matId == 9) {`;

function replaceRequired(source: string, target: string, replacement: string, label: string): string {
  if (!source.includes(target)) {
    throw new Error(`mongle-3d-hat-glsl: missing anchor (${label})`);
  }
  return source.replace(target, replacement);
}

/**
 * `mongle-3d-glsl.ts`의 프래그먼트 셰이더에 `uHat` 유니폼과 모자 SDF·재질을 합성한다.
 */
export function buildHatFragSrc(isQuaker: boolean): string {
  let src = buildFragSrc(isQuaker);
  src = replaceRequired(
    src,
    "uniform int   uRole;      // 0=commodore, 1=commander, 2=member",
    "uniform int   uRole;      // 0=commodore, 1=commander, 2=member\nuniform int   uHat;       // -1=default, 0=admiral, 1=crown, 2=explorer, 3=none, 4=flower_crown, 6=santa",
    "uHat uniform",
  );
  src = replaceRequired(
    src,
    "vec2 mapStateBadge(",
    `${HAT_SDF_HELPERS_GLSL}\nvec2 mapStateBadge(`,
    "hat helpers",
  );
  src = replaceRequired(
    src,
    QUAKER_DEFAULT_CAP_BLOCK,
    QUAKER_HAT_SWITCH_BLOCK,
    "quaker hat switch",
  );
  src = replaceRequired(
    src,
    MONGLE_ROLE_BLOCK,
    MONGLE_HAT_AND_ROLE_BLOCK,
    "mongle hat switch",
  );
  src = replaceRequired(
    src,
    "  } else if (matId == 9) {",
    EXTRA_HAT_MATERIALS_GLSL,
    "hat materials",
  );
  return src;
}

/**
 * 제독 4종 착용 모자(`admiral`, `crown`, `explorer`, `flower_crown`) 공용 3D SDF GLSL 조각.
 *
 * `mongle-actor-rig.ts`(더 월드·컴패니언)와 `admiral-3d-glsl.ts`(콘솔 제독 아바타)가 공유한다.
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
    float brim = sdFlatEllipsoid(epHat - vec3(0.0, -0.04, 0.02), vec3(0.68, 0.055, 0.64));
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
