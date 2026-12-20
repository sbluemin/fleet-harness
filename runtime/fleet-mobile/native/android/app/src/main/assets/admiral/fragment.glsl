#version 300 es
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
uniform int   uMini;          // 1=mini icon (skip floor shadow)
uniform int   uLightBg;       // 1=light theme background adjustment
uniform vec3  uBaseCol;
uniform vec2  uFragOffset;
uniform int   uLoopZero;      // always 0 — prevents forced loop unrolling
uniform vec4  uRig0;          // offset.xyz, roll
uniform vec4  uRig1;          // scale.xyz, yawAdd
uniform vec4  uRig2;          // pitchAdd, eyeShift.xy, eyeBlink
uniform vec4  uRig3;          // wingFlapL, wingFlapR, hatBounce, supermanPose
uniform vec4  uRig4;          // fightPose, legStride, auraBoost, blushAdd
uniform int   uRigExprMode;   // 0=normal, 1=happy, 2=sleepy, 3=surprised, 4=focused, 5=wink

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

vec2 opU(vec2 a, vec2 b) { return a.x < b.x ? a : b; }

struct AnimRig {
  vec3  offset;
  vec3  scale;
  float roll;
  float yawAdd;
  float pitchAdd;
  vec2  eyeShift;
  float eyeBlink;
  float wingFlapL;
  float wingFlapR;
  float hatBounce;
  float supermanPose;
  float fightPose;
  float legStride;
  float auraBoost;
  float blushAdd;
  int   exprMode;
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
  q.xy = rot2(-rig.roll) * q.xy;
  q.yz = rot2(rig.pitchAdd) * q.yz;
  return q;
}

vec3 toLocal(vec3 p, AnimRig rig) {
  return toPoseDir(p - rig.offset, rig) / rig.scale;
}

float sdMarioStar(vec3 q, AnimRig rig) {
  vec3 sp = q - vec3(0.0, 0.01, 0.0);
  float core = sdEllipsoid(sp, vec3(0.45, 0.43, 0.38));

  float topY = (uHat == 3) ? 0.55 : ((uHat == 4) ? 0.41 : 0.39);
  float topPt = sdRoundCone(sp, vec3(0.0, 0.08, 0.0), vec3(0.0, topY, 0.0), 0.255, 0.155);

  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  float fp = clamp(rig.fightPose, -0.35, 1.0);

  vec3 armLStart = mix(vec3(-0.14, 0.03, 0.0), vec3(-0.14, 0.02, -0.02), sm);
  vec3 armLBase = vec3(-0.56, 0.17, 0.0);
  vec2 alOff = rot2(rig.wingFlapL * 0.26) * (armLBase.xy - armLStart.xy);
  vec3 armLTip = vec3(armLStart.xy + alOff, 0.0);
  if (fp > 0.001) {
    armLTip = mix(armLTip, vec3(-0.48, 0.45, 0.12), fp);
  } else if (fp < -0.001) {
    armLTip = mix(armLTip, vec3(-0.52, -0.02, 0.06), -fp);
  }
  armLTip = mix(armLTip, vec3(-0.38, -0.08, -0.05), sm);
  float armL = sdRoundCone(sp, armLStart, armLTip, 0.245, 0.152);

  vec3 armRStart = mix(vec3(0.14, 0.03, 0.0), vec3(0.12, 0.14, 0.03), sm);
  vec3 armRBase = vec3(0.56, 0.17, 0.0);
  vec2 arOff = rot2(-rig.wingFlapR * 0.26) * (armRBase.xy - armRStart.xy);
  vec3 armRTip = vec3(armRStart.xy + arOff, 0.0);
  if (fp > 0.001) {
    armRTip = mix(armRTip, vec3(0.48, 0.45, 0.12), fp);
  } else if (fp < -0.001) {
    armRTip = mix(armRTip, vec3(0.52, -0.02, 0.06), -fp);
  }
  armRTip = mix(armRTip, vec3(0.22, 0.66, 0.06), sm);
  float armR = sdRoundCone(sp, armRStart, armRTip, 0.245, 0.152);

  vec3 legLTip = vec3(-0.35, -0.47, 0.0);
  vec3 legRTip = vec3( 0.35, -0.47, 0.0);
  if (abs(rig.legStride) > 0.001) {
    legLTip += vec3(0.0, max(0.0, rig.legStride) * 0.08, rig.legStride * 0.16);
    legRTip += vec3(0.0, max(0.0, -rig.legStride) * 0.08, -rig.legStride * 0.16);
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

float sdPlushOnly(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  return sdMarioStar(q, rig) * sMin;
}

struct CapeDrape {
  float u;
  float speed;
  float billow;
  float hemY;
  float halfW;
};

CapeDrape capeDrape(float y, float sm, float auraBoost) {
  float lenSpan = mix(0.48, 0.62, sm);
  float u = clamp((-0.09 - y) / lenSpan, 0.0, 1.0);
  float spd = clamp((uState == 1 ? 1.8 : (uState == 2 ? 2.4 : (uState == 3 ? 2.1 : 0.6))) + sm * 4.8 + auraBoost * 1.4, 0.0, 8.5);
  float billow = (0.11 + spd * 0.044) * (u * u);
  float hemY = mix(-0.56, -0.68, sm) + billow * mix(0.22, 0.08, sm);
  float halfW = mix(0.23, mix(0.38, 0.42, sm), u);
  return CapeDrape(u, spd, billow, hemY, halfW);
}

float sdStarlightCape(vec3 q, float t, AnimRig rig) {
  float sm = clamp(rig.supermanPose, 0.0, 1.0);
  CapeDrape cape = capeDrape(q.y, sm, rig.auraBoost);
  float u = cape.u;
  float spd = cape.speed;
  float flutter = sin(t * (4.2 + spd * 1.2) - u * 5.4 + q.x * 4.0) * (0.016 + spd * 0.0065) * (u * u);
  float midY = 0.5 * (-0.09 + cape.hemY);
  float halfH = max(0.07, 0.5 * (-0.11 - cape.hemY));
  float curveZ = mix(-0.425, -0.465, sm) - mix(0.12, 0.18, sm) * u - cape.billow * mix(1.0, 0.72, sm) + flutter + mix(0.20, 0.10, sm) * q.x * q.x;
  vec3 cp = vec3(q.x, q.y - midY, q.z - curveZ);
  return sdRoundBox(cp, vec3(cape.halfW, halfH, 0.005), 0.032) * 0.65;
}

float sdFlatEllipsoid(vec3 p, vec3 r) {
  float d = sdEllipsoid(p, r);
  return (d > 0.0) ? max(d, length(max(abs(p) - r, 0.0))) : d;
}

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
    vec3 cp = hatOrigin - vec3(0.0, hb, 0.0);
    cp.yz = rot2(-0.14 - hb * 0.65) * cp.yz;

    vec2 bandXZ = cp.xz / vec2(0.410, 0.390);
    float rBand = (length(bandXZ) - 1.0) * 0.390;
    float hBand = abs(cp.y - 0.012) - 0.072;
    float band = length(max(vec2(rBand, hBand), 0.0)) + min(max(rBand, hBand), 0.0) - 0.022;

    float crownBase = sdFlatEllipsoid(cp - vec3(0.0, 0.098, -0.01), vec3(0.455, 0.095, 0.432));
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
    float visor = sdFlatEllipsoid(vec3(vp.x, vp.y + visorArch, vp.z), vec3(0.361, 0.026, 0.251)) * 0.85 - 0.0034;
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

vec3 mapScene(vec3 p, AnimRig rig) {
  vec3 q = toLocal(p, rig);
  float sMin = min(rig.scale.x, min(rig.scale.y, rig.scale.z));
  float starD = sdMarioStar(q, rig) * sMin;
  vec2 res = vec2(starD, 11.0);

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
  } else {
    float hatY = (uHat == 4) ? 0.46 : ((uHat == 1) ? 0.52 : 0.49);
    res = mapAdmiralHats(res, q - vec3(0.0, hatY, 0.0), hb, sMin, uHat);
  }
  return vec3(res, starD);
}

vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0005)), vec3(2.2)); }

vec3 plushColorAt(vec3 q) {
  vec3 col = uBaseCol;
  float tipBright = smoothstep(0.30, 0.74, length(q.xy));
  return mix(col, mix(col, vec3(1.0, 0.98, 0.78), 0.35), tipBright * 0.50);
}

vec3 stateAuraColor() {
  if (uState == 1) {
    return toLinear(mix(vec3(1.0, 0.87, 0.34), vec3(0.30, 0.88, 0.98), 0.36));
  }
  if (uState == 2) {
    return toLinear(mix(vec3(1.0, 0.90, 0.40), vec3(0.28, 0.92, 0.56), 0.38));
  }
  if (uState == 3) {
    return (uAttentionTone == 1)
      ? toLinear(vec3(0.99, 0.34, 0.36))
      : toLinear(vec3(1.0, 0.70, 0.16));
  }
  return toLinear(vec3(1.0, 0.88, 0.40));
}

void main() {
  vec2 uv = (vUv - 0.5) * 2.0;

  float camDist = 3.38;
  vec3 ro = vec3(0.0, 0.0, camDist);
  vec3 rd = normalize(vec3(uv * 0.96, -2.55));

  mat2 rP = rot2(uPitch);
  mat2 rY = rot2(uYaw);
  ro.yz = rP * ro.yz; rd.yz = rP * rd.yz;
  ro.xz = rY * ro.xz; rd.xz = rY * rd.xz;
  ro.y += 0.11;

  AnimRig rig = unpackAnimRig();
  vec3 auraColLin = stateAuraColor();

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

      float eyeMask = 0.0;
      float eyeGlint = 0.0;
      if (q.z > 0.08 && nLoc.z > 0.16) {
        float frontFade = smoothstep(0.16, 0.36, nLoc.z);
        int expr = rig.exprMode;
        float blushAmt = clamp(max(rig.blushAdd, (expr == 1 || expr == 5) ? 0.76 : 0.0), 0.0, 1.0);
        float eyeY = 0.04;
        vec2 ep = q.xy - vec2(0.0, eyeY) - rig.eyeShift * 0.58;
        vec2 eL = ep - vec2(-0.132, 0.0);
        vec2 eR = ep - vec2( 0.132, 0.0);

        if (expr == 1) {
          float dArc = min(sdHappyEyeArc(eL), sdHappyEyeArc(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dArc)) * frontFade;
        } else if (expr == 2) {
          float dSlp = min(sdSleepyEyeLine(eL), sdSleepyEyeLine(eR));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dSlp)) * frontFade;
        } else if (expr == 3) {
          float dEye = min(length(eL), length(eR)) - 0.096;
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float g1 = 1.0 - smoothstep(0.022, 0.036, length(nearE - vec2(-0.022, 0.032)));
          float g2 = 1.0 - smoothstep(0.011, 0.020, length(nearE - vec2(0.024, -0.024)));
          eyeGlint = clamp(g1 + g2 * 0.85, 0.0, 1.0) * eyeMask;
        } else if (expr == 4) {
          float dEyeL = max(sdRoundedBox2(eL, vec2(0.046, 0.112), 0.044), eL.y - (0.042 - eL.x * 0.30));
          float dEyeR = max(sdRoundedBox2(eR, vec2(0.046, 0.112), 0.044), eR.y - (0.042 + eR.x * 0.30));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dEyeL, dEyeR))) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          eyeGlint = (1.0 - smoothstep(0.014, 0.024, length(nearE - vec2(-0.010, 0.012)))) * eyeMask;
        } else if (expr == 5) {
          float dL = sdRoundedBox2(eL, vec2(0.044, 0.128), 0.042);
          float dR = sdHappyEyeArc(eR);
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, min(dL, dR))) * frontFade;
          if (dL < dR) {
            eyeGlint = (1.0 - smoothstep(0.015, 0.027, length(eL - vec2(-0.009, 0.056)))) * eyeMask;
          }
        } else {
          float hE = max(0.015, 0.128 * rig.eyeBlink);
          float dEye = min(sdRoundedBox2(eL, vec2(0.044, hE), 0.042),
                           sdRoundedBox2(eR, vec2(0.044, hE), 0.042));
          eyeMask = (1.0 - smoothstep(-0.007, 0.008, dEye)) * frontFade;
          vec2 nearE = (length(eL) < length(eR)) ? eL : eR;
          float gTop = 1.0 - smoothstep(0.015, 0.027, length(nearE - vec2(-0.009, 0.056 * rig.eyeBlink)));
          eyeGlint = gTop * eyeMask;
        }

        float finalBlush = max(0.30, blushAmt * 0.72);
        float bM = min(
          length((q.xy - vec2(-0.240, eyeY - 0.105)) / vec2(0.092, 0.052)),
          length((q.xy - vec2( 0.240, eyeY - 0.105)) / vec2(0.092, 0.052))
        );
        starAlbedo = mix(starAlbedo, vec3(0.99, 0.56, 0.54), (1.0 - smoothstep(0.20, 1.0, bM)) * finalBlush * frontFade);
      }

      grazeMask = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.55) * 0.62 * (1.0 - eyeMask);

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

      if (rig.auraBoost > 0.01) {
        float auraPulse = 0.90 + 0.10 * sin(uTime * 5.2);
        coreCol += auraColLin * (0.14 * rig.auraBoost + velvet * (0.72 * rig.auraBoost)) * auraPulse * (1.0 - eyeMask);
      }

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
        coreCol = (toLinear(vec3(0.11, 0.13, 0.20)) * (0.35 + 0.90 * wrap)
          + vec3(0.06, 0.07, 0.10) * (spec * 0.65 + 0.46 * rim)) * ao;
      } else if (mId == 3) {
        coreCol = (mix(vec3(0.26, 0.28, 0.34), toLinear(vec3(0.95, 0.94, 0.91)), wrap)
          + vec3(0.09, 0.085, 0.075) * rim) * ao;
      } else if (mId == 4) {
        vec3 darkGold = toLinear(vec3(0.42, 0.26, 0.08));
        vec3 brightGold = toLinear(vec3(0.98, 0.78, 0.28));
        float backRim = pow(max(dot(N, L3), 0.0), 2.8);
        coreCol = (mix(darkGold, brightGold, 0.26 + 0.78 * wrap)
          + vec3(1.0, 0.90, 0.58) * (spec * 0.78 + rim * 0.14)
          + brightGold * backRim * 0.36) * ao;
      } else if (mId == 5) {
        coreCol = (toLinear(vec3(0.16, 0.20, 0.32)) * (0.35 + 0.82 * wrap)
          + vec3(0.04, 0.052, 0.09) * rim) * ao;
      } else if (mId == 6) {
        vec3 orbCol = toLinear(vec3(1.0, 0.90, 0.42));
        coreCol = (orbCol * (0.46 + 0.72 * wrap)
          + vec3(1.0, 0.96, 0.82) * spec * 0.55
          + orbCol * rim * 0.28) * ao;
      } else if (mId == 8) {
        coreCol = (toLinear(vec3(0.54, 0.33, 0.17)) * (0.36 + 0.80 * wrap)
          + vec3(0.35, 0.22, 0.10) * (spec * 0.12 + rim * 0.18)) * ao;
      } else if (mId == 9) {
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
        float outerTrimW = (uCape == 1) ? 0.095 : 0.080;
        float outerTrim = smoothstep(1.0 - outerTrimW - 0.016, 1.0 - outerTrimW + 0.016, capeU);
        float backFace = smoothstep(-0.12, 0.28, -nLocC.z) * smoothstep(0.14, 0.26, -q.z);
        vec2 stP = vec2(capeV * 0.31, (0.48 - capeU) * 0.44);
        float dBackStar = sdStar5_2D(stP, (uCape == 1) ? 0.118 : 0.106, (uCape == 2) ? 0.50 : 0.44);
        float backStarMask = (1.0 - smoothstep(-0.008, 0.008, dBackStar)) * backFace;
        vec3 goldTrimCol = toLinear(vec3(0.96, 0.78, 0.26)) * (0.54 + 0.56 * clothWrap)
          + vec3(0.95, 0.86, 0.52) * spec * 0.18;
        coreCol = mix(capeVelvet, goldTrimCol, clamp(max(outerTrim * 0.9, backStarMask), 0.0, 1.0)) * ao;
      } else if (mId == 12) {
        vec3 leafDark = toLinear(vec3(0.20, 0.52, 0.24));
        vec3 leafBright = toLinear(vec3(0.42, 0.76, 0.32));
        coreCol = (mix(leafDark, leafBright, 0.35 + 0.55 * wrap)
          + toLinear(vec3(0.68, 0.92, 0.42)) * rim * 0.24) * ao;
      } else if (mId == 13) {
        coreCol = (toLinear(vec3(0.28, 0.56, 0.27)) * (0.44 + 0.64 * wrap)
          + toLinear(vec3(0.62, 0.84, 0.44)) * rim * 0.14) * ao;
      } else if (mId == 14) {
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
        float pulse = 0.92 + 0.12 * sin(uTime * 3.4);
        vec3 mote = toLinear(vec3(1.0, 0.90, 0.42));
        coreCol = mote * (0.78 + 0.34 * wrap) * pulse + vec3(1.0, 0.96, 0.80) * spec * 0.28;
      }
    }
    coreAlpha = 1.0;
  }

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
  outRgb = (outRgb * (2.51 * outRgb + 0.03)) / (outRgb * (2.43 * outRgb + 0.59) + 0.14);
  outRgb = pow(clamp(outRgb, 0.0, 1.0), vec3(1.0 / 2.2));

  fragColor = vec4(outRgb, clamp(outA, 0.0, 1.0));
}
