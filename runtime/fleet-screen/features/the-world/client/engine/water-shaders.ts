/** 시냇물과 각 지역 수면이 함께 쓰는 값과 기울기. */
export const WATER_NOISE_GLSL = /* glsl */ `vec2 hash22(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 값(-1..1)과 기울기를 한 번에 돌려주는 노이즈. 물결의 법선에 쓴다.
vec3 waveNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2(b - a + k * u.y, c - a + k * u.x)) * 2.0 - vec3(1.0, 0.0, 0.0);
}

`;

/**
 * WATER_NOISE_GLSL(또는 이를 포함하는 BROOK_SHARED_GLSL) 뒤에 넣는다.
 * p는 바닥의 고정 좌표(m), flow는 물길을 따라 잰 좌표(m). shore는 깊은 곳 0, 물가 1.
 * 반사와 얼음은 각 장소에서 더한다. body와 light는 그 시각의 물빛과 바닥에 닿는 빛이다.
 */
export const WATER_SURFACE_GLSL = /* glsl */ `
uniform sampler2D uBed;

struct WaterRipples {
  vec2 tilt;
  float swell;
  float fleck;
};

WaterRipples waterRipples(vec2 flow, float t, float dist) {
  vec2 q = flow - vec2(t * 0.62, 0.0);
  vec3 broad = waveNoise(q * vec2(0.85, 1.55) + 3.7);
  vec3 mid = waveNoise(vec2((flow.x - t * 0.98) * 2.1 + flow.y * 0.7, flow.y * 3.3 - t * 0.16) + 17.3);
  float detail = 1.0 - smoothstep(14.0, 65.0, dist);
  vec3 fine = vec3(0.0);
  if (detail > 0.0) {
    fine = waveNoise(vec2((flow.x - t * 0.42) * 4.7 - flow.y * 1.9, flow.y * 6.6 + t * 0.34) + 41.9) * detail;
  }
  vec2 tilt = broad.yz * vec2(0.036, 0.060) + mid.yz * vec2(0.052, 0.082) + fine.yz * vec2(0.049, 0.067);
  return WaterRipples(tilt, 0.52 * broad.x + 0.32 * mid.x + 0.16 * fine.x, fine.x + mid.x * 0.45);
}

float waterWash(float shore, WaterRipples w) {
  float edge = shore + w.swell * 0.058;
  float wash = 1.0 - smoothstep(0.009, 0.066, abs(edge - 0.85));
  float lace = 1.0 - smoothstep(0.0, 0.034, abs(edge - 0.70 - w.swell * 0.085));
  return (wash * 0.46 + lace * 0.18) * smoothstep(0.04, 0.78, w.fleck);
}

vec3 waterBed(vec2 p, WaterRipples w, float shore, vec3 body, vec3 light, bool visible) {
  // 물가와 깊은 물이 한 화소 묶음에 걸쳐도 같은 밉을 고르도록 분기 전에 미분한다.
  vec2 dx = dFdx(p) * 0.36;
  vec2 dy = dFdy(p) * 0.36;
  if (!visible) return body;
  float depth = 1.0 - smoothstep(0.02, 1.02, shore + 0.035 * w.swell);
  vec2 uvBed = (p - w.tilt * mix(0.14, 0.62, depth)) * 0.36;
  // 고정 바닥의 미분값으로 밉을 골라 움직이는 잔결 아래에서도 자갈의 크기를 유지한다.
  vec4 stones = textureGrad(uBed, uvBed, dx, dy);
  vec3 gravel = mix(vec3(0.30, 0.26, 0.19), vec3(0.48, 0.44, 0.36), smoothstep(0.34, 0.62, stones.a));
  gravel *= (0.55 + 0.90 * stones.b) * (0.72 + 0.42 * smoothstep(0.06, 0.55, stones.a));
  // 깊은 곳의 잔자갈은 흐려지고, 가장자리에는 젖은 모래가 드러난다.
  gravel = mix(gravel, vec3(0.47, 0.39, 0.27), smoothstep(0.76, 1.08, shore) * 0.65);
  gravel = mix(gravel, vec3(0.34, 0.31, 0.26), smoothstep(0.48, 1.0, depth) * 0.73);
  vec3 through = exp(-depth * vec3(4.2, 1.83, 1.70));
  vec3 base = body * (1.0 - through) + gravel * light * through;
  return base * (1.0 - 0.16 * smoothstep(0.76, 1.05, shore));
}

vec3 waterBed(vec2 p, WaterRipples w, float shore, vec3 body, vec3 light) {
  return waterBed(p, w, shore, body, light, true);
}
`;
