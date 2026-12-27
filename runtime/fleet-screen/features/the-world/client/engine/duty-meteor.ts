import {
  BufferGeometry, DataTexture, DoubleSide, Float32BufferAttribute, FloatType, GLSL3, InstancedBufferAttribute, RGBAFormat,
  InstancedBufferGeometry, Mesh, ShaderMaterial, type Scene, Vector3,
} from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";

export const FLIGHT_SECONDS = 6;
export const AFTERGLOW_SECONDS = 10;

export function dutyArc(from: Vector3, to: Vector3, lane: number, approach: number) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  const bend = (42 + lane * 12) / Math.max(1, distance);
  const height = Math.max(approach * 1.35, 142 + Math.min(80, distance * 0.14) + lane * 9);
  const lift = new Vector3(-dz * bend, height, dx * bend);
  // 4t(1-t) * lift.y가 진입 높이에 도달하는 첫 시각. 귀환 시에도 같은 통로로 이륙한다.
  const vertical = (1 - Math.sqrt(1 - approach / height)) / 2;
  return { from, to, lift, vertical };
}

export type DutyArc = ReturnType<typeof dutyArc>;

// 이륙과 착지 때 수평 속도를 줄여 마을과 항구의 지붕을 넘는다.
export function sampleDutyArc(arc: DutyArc, t: number, out: Vector3) {
  const u = Math.min(1, Math.max(0, (t - arc.vertical) / (1 - 2 * arc.vertical)));
  const s = u * u * (3 - 2 * u);
  out.lerpVectors(arc.from, arc.to, s).addScaledVector(arc.lift, 4 * s * (1 - s));
  out.y = arc.from.y + (arc.to.y - arc.from.y) * s + arc.lift.y * 4 * t * (1 - t);
  return out;
}

// 한 인스턴스에 궤적, 별가루, 선두의 별을 묶는다. 안개의 영향을 받지 않되 지형 깊이는 지킨다.
// 초당 20개 위치와 연속 이동 때 경계마다 반복하는 양 끝점을 함께 보관한다.
const HISTORY_SIZE = 320;
const CURVE_STEPS = 5;
const vertexShader = /* glsl */ `
#ifdef ADMIRAL
uniform highp sampler2D historyMap;
uniform int last;
uniform int count;
uniform float now;
uniform float night;
out float daylight;
const int capacity = ${HISTORY_SIZE};
vec4 readPoint(int back) {
  int index = (last + capacity - clamp(back, 0, count - 1)) % capacity;
  return texelFetch(historyMap, ivec2(index, 0), 0);
}
#else
in vec4 originTime;
in vec3 destination;
in vec4 lift;
#endif
in float kind;
out vec2 coord;
out float ribbonWidth;
out float age;
out float visibility;
flat out float part;
const float flight = ${FLIGHT_SECONDS.toFixed(1)};

void main() {
  #ifdef ADMIRAL
  daylight = 1. - night;
  // 균일 3차 B-스플라인. 양 끝을 반복해 현재 몸과 착지점에 붙이고,
  // 저프레임에서도 저장점 사이의 접선이 끊기지 않게 한다.
  float cursor = (1. - position.z) * float(capacity + 1) - 1.;
  float back = min(cursor, float(count));
  int i = int(floor(back));
  float u = fract(back);
  vec4 a = readPoint(i - 1);
  vec4 b = readPoint(i);
  vec4 c = readPoint(i + 1);
  vec4 e = readPoint(i + 2);
  // 음수 시각은 두 비행 사이의 경계다. 이 구간은 폭과 빛을 모두 0으로 만든다.
  bool gap = b.w < 0. || c.w < 0.;
  a.w = abs(a.w);
  b.w = abs(b.w);
  c.w = abs(c.w);
  e.w = abs(e.w);
  vec4 c0 = (a + 4. * b + c) / 6.;
  vec4 c1 = (c - a) * 0.5;
  vec4 c2 = (a - 2. * b + c) * 0.5;
  vec4 c3 = (e - a + 3. * (b - c)) / 6.;
  vec4 samplePoint = c0 + u * (c1 + u * (c2 + u * c3));
  vec3 point = samplePoint.xyz;
  age = max(0., now - samplePoint.w);
  float t = samplePoint.w / flight;
  float arc = 1.;
  float seed = floor(b.w * 100.) * 1.317;
  if (kind > 0.5 && kind < 1.5 && (gap || cursor >= float(count) || age >= ${AFTERGLOW_SECONDS.toFixed(1)})) {
    gl_Position = vec4(2., 2., 2., 1.);
    return;
  }
  #else
  float clock = originTime.w;
  float head = clamp(clock / flight, 0., 1.);
  float t = min(position.z, head);
  float arc = 4. * t * (1. - t);
  vec3 path = destination - originTime.xyz;
  float u = clamp((t - lift.w) / (1. - 2. * lift.w), 0., 1.);
  float s = smoothstep(0., 1., u);
  vec3 point = originTime.xyz + path * s;
  point.xz += lift.xz * (4. * s * (1. - s));
  point.y += lift.y * arc;
  float seed = position.z * 1281.;
  age = clock - t * flight;
  if (kind > 0.5 && kind < 1.5 && (position.z > head || age >= ${AFTERGLOW_SECONDS.toFixed(1)})) {
    gl_Position = vec4(2., 2., 2., 1.);
    return;
  }
  #endif
  point.y += 0.68;
  vec4 mv = modelViewMatrix * vec4(point, 1.);
  float d = length(mv.xyz);
  float unit = max(0.38, d * 0.0021);
  float rise = smoothstep(0., 0.19, arc);
  visibility = smoothstep(2., 7., d);
  #ifdef ADMIRAL
  // 추격 카메라로 다가오는 궤적은 몸과 조작 시야를 비워 둔다.
  visibility = smoothstep(1.1, 3.9, -mv.z) * mix(0.53 + 0.32 * daylight, 1., smoothstep(8., 32., d));
  #endif
  part = kind;
  coord = position.xy;
  ribbonWidth = 1.;
  if (kind < 0.5) {
    #ifdef ADMIRAL
    vec3 velocity = -(c1.xyz + u * (2. * c2.xyz + u * 3. * c3.xyz));
    if (back <= -0.99) velocity = readPoint(0).xyz - readPoint(1).xyz;
    if (back >= float(count) - 0.01) velocity = readPoint(count - 2).xyz - readPoint(count - 1).xyz;
    #else
    float speed = 6. * u * (1. - u) / (1. - 2. * lift.w);
    vec3 velocity = path * speed;
    velocity.xz += lift.xz * (4. - 8. * s) * speed;
    velocity.y += lift.y * (4. - 8. * t);
    #endif
    vec3 tangent = mat3(modelViewMatrix) * velocity;
    vec2 axis = tangent.xy * (-mv.z) + mv.xy * tangent.z;
    vec2 normal = normalize(vec2(-axis.y, axis.x) + vec2(0.00001));
    float width = min(d * 0.06, (1.2 + 10.6 * rise) * (unit + 0.54));
    #ifdef ADMIRAL
    width = min(width, d * mix(0.015, 0.051, smoothstep(1., 8., d)));
    if (gap) width = visibility = 0.;
    width *= 1. - 0.86 * smoothstep(0.35, 9.5, age);
    visibility *= smoothstep(0.015, 0.095, age) * smoothstep(0., 0.18, now - abs(readPoint(count - 1).w));
    #else
    visibility *= smoothstep(0., 0.032, min(t, 1. - t));
    #endif
    mv.xy += normal * position.x * width;
    // 폭이 급변하는 이륙·착지 구간에서도 삼각형의 대각선을 따라 중심선이 꺾이지 않도록 거리로 보간한다.
    coord.x *= width;
    ribbonWidth = width;
    coord.y = t;
  } else if (kind < 1.5) {
    float size = fract(seed * 31.72);
    float spread = (0.6 + 8.8 * rise) * (unit + 0.65) * (0.35 + min(age, 4.) * 0.36);
    #ifdef ADMIRAL
    spread *= smoothstep(0., 30., d);
    unit = min(unit, d * (0.010 + 0.007 * daylight));
    visibility *= 1. + 0.55 * daylight;
    #endif
    mv.xy += vec2(sin(seed), cos(seed * 1.7)) * spread;
    mv.y -= age * age * 0.19;
    mv.xy += position.xy * unit * (1.25 + 5.6 * pow(size, 6.));
    visibility *= (0.58 + 0.42 * sin(seed + age * 4.));
  } else {
    #ifdef ADMIRAL
    mv.xy += position.xy * min(d * 0.064, (unit + 0.14) * 25.);
    visibility *= (1. - smoothstep(0., 0.55, age)) * smoothstep(2., 20., d);
    #else
    float burst = 1. + 0.75 * exp(-abs(clock - flight) * 3.);
    mv.xy += position.xy * min(d * 0.125, (unit + 0.14) * 25. * burst);
    visibility *= smoothstep(0., 0.35, clock) * (1. - smoothstep(0., 1., age));
    #endif
  }
  gl_Position = projectionMatrix * mv;
}
`;

const fragmentShader = /* glsl */ `
#ifdef ADMIRAL
in float daylight;
#endif
in vec2 coord;
in float ribbonWidth;
in float age;
in float visibility;
flat in float part;
out vec4 fragColor;

void main() {
  float fade = 1. - smoothstep(1.4, ${AFTERGLOW_SECONDS.toFixed(1)}, age);
  float heat = exp(-age * 1.25);
  vec3 gold = vec3(3.8, 1.10, 0.065);
  vec3 ice = vec3(0.015, 0.72, 2.9);
  vec3 iris = vec3(0.28, 0.025, 1.38);
  vec3 color;
  float alpha;
  if (part < 0.5) {
    float x = coord.x / max(0.001, ribbonWidth);
    float u = coord.y;
    float wave = sin(u * 21. + age * 0.98);
    float core = exp(-abs(x) * 18.);
    float silk = exp(-abs(x - 0.33 * wave) * 30.) + exp(-abs(x + 0.42 * wave) * 40.);
    float band = exp(-abs(x) * 3.1);
    color = mix(iris, ice, smoothstep(-0.21, 0.18, x));
    color = mix(color, gold, clamp(heat * 0.72 + silk, 0., 1.));
    #ifdef ADMIRAL
    color = mix(color, vec3(3.8, 0.65, 0.015), heat * daylight * 0.86);
    color += core * mix(vec3(4.5, 3.0, 1.65), vec3(4.6, 1.4, 0.03), heat * daylight);
    #else
    color += core * vec3(4.5, 3.0, 1.65);
    #endif
    alpha = (1.09 * band + core + 0.73 * silk) * (0.80 + heat * 0.4);
    alpha *= 1. - smoothstep(0.68, 1., abs(x));
  } else {
    vec2 p = abs(coord);
    float r = length(p);
    float spark = max(0., 1. - r - 32. * p.x * p.y);
    if (part < 1.5) {
      color = mix(ice, gold, smoothstep(0.25, 0.78, visibility)) + 2. * spark;
      alpha = 1.6 * spark + exp(-6. * r);
    } else {
      float glow = exp(-r * 5.5);
      color = mix(vec3(1.45, 0.22, 0.055), gold, glow) + spark * vec3(5., 4., 3.);
      alpha = glow * 1.8 + spark * spark * 1.9;
    }
  }
  float opacity = min(1., alpha) * visibility * fade;
  if (opacity < 0.003) discard;
  fragColor = vec4(color, opacity);
  ${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

function fillMeteorGeometry(geometry: BufferGeometry, segments: number, stars: number, newestFirst = false) {
  const vertices: number[] = [];
  const indices: number[] = [];
  const parts: number[] = [];
  const quad = (start: number) => indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3);
  for (let i = 0; i <= segments; i++) {
    vertices.push(-1, 0, i / segments, 1, 0, i / segments);
    parts.push(0, 0);
    if (i < segments) quad(i * 2);
  }
  for (let i = 0; i <= stars; i++) {
    const t = i / stars;
    const kind = i === stars ? 2 : 1;
    quad(parts.length);
    vertices.push(-1, -1, t, 1, -1, t, -1, 1, t, 1, 1, t);
    parts.push(kind, kind, kind, kind);
  }
  if (newestFirst) {
    // 가장 최근의 별 하나와 그 뒤쪽 구간부터 묶어 미사용 이력은 그리지 않는다.
    const ordered: number[] = [];
    for (let i = stars; i >= 0; i--) {
      const star = (segments + i) * 6;
      const end = i * CURVE_STEPS * 6;
      ordered.push(...indices.slice(star, star + 6));
      if (i > 0) ordered.push(...indices.slice(end - CURVE_STEPS * 6, end));
    }
    geometry.setIndex(ordered);
  } else {
    geometry.setIndex(indices);
  }
  geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("kind", new Float32BufferAttribute(parts, 1));
}

function mountMeteor(scene: Scene, geometry: BufferGeometry, uniforms?: Record<string, { value: unknown }>) {
  const material = new ShaderMaterial({
    glslVersion: GLSL3, vertexShader, fragmentShader,
    ...(uniforms ? { uniforms, defines: { ADMIRAL: 1 } } : {}),
    transparent: true, depthWrite: false, side: DoubleSide, forceSinglePass: true,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 5;
  scene.add(mesh);
  return { mesh, material };
}

export function createDutyMeteors(scene: Scene) {
  const geometry = new InstancedBufferGeometry();
  fillMeteorGeometry(geometry, 128, 192);
  const capacity = 64;
  const origins = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const ends = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  const lifts = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  geometry.setAttribute("originTime", origins);
  geometry.setAttribute("destination", ends);
  geometry.setAttribute("lift", lifts);
  const { mesh, material } = mountMeteor(scene, geometry);
  const trails: { arc: DutyArc; start: number }[] = [];
  return {
    launch(arc: DutyArc, start: number) {
      if (trails.length >= capacity) trails.shift();
      trails.push({ arc, start });
    },
    update(now: number, reduced: boolean) {
      if (reduced) trails.length = 0;
      if (!trails.length && !mesh.visible) return;
      let n = 0;
      for (let i = trails.length - 1; i >= 0; i--) {
        const { arc, start } = trails[i]!;
        const age = now - start;
        if (age > FLIGHT_SECONDS + AFTERGLOW_SECONDS) {
          trails.splice(i, 1);
          continue;
        }
        if (age < 0) continue;
        origins.setXYZW(n, arc.from.x, arc.from.y, arc.from.z, age);
        ends.setXYZ(n, arc.to.x, arc.to.y, arc.to.z);
        lifts.setXYZW(n, arc.lift.x, arc.lift.y, arc.lift.z, arc.vertical);
        n++;
      }
      mesh.visible = n > 0;
      geometry.instanceCount = n;
      if (n) origins.needsUpdate = ends.needsUpdate = lifts.needsUpdate = true;
    },
    dispose() {
      scene.remove(mesh);
      geometry.dispose();
      material.dispose();
    },
  };
}

// 제독은 경로를 미리 정할 수 없어 실제 위치와 통과 시각만 초당 20회 순환 버퍼에 보관한다.
// 마지막 한 점은 매 프레임 갱신해서 짧은 바로 가기와 급선회도 몸에서 떨어지지 않는다.
export function createAdmiralMeteor(scene: Scene) {
  const geometry = new BufferGeometry();
  fillMeteorGeometry(geometry, (HISTORY_SIZE + 1) * CURVE_STEPS, HISTORY_SIZE + 1, true);
  const data = new Float32Array(HISTORY_SIZE * 4);
  const history = new DataTexture(data, HISTORY_SIZE, 1, RGBAFormat, FloatType);
  const uniforms = { historyMap: { value: history }, last: { value: 0 }, count: { value: 0 }, now: { value: 0 }, night: { value: 0 } };
  const { mesh, material } = mountMeteor(scene, geometry, uniforms);
  let active = false;
  let nextSample = 0;
  let lastMove = -Infinity;

  function appendPoint(x: number, y: number, z: number, time: number) {
    uniforms.last.value = (uniforms.last.value + 1) % HISTORY_SIZE;
    uniforms.count.value = Math.min(HISTORY_SIZE, uniforms.count.value + 1);
    const offset = uniforms.last.value * 4;
    data[offset] = x;
    data[offset + 1] = y;
    data[offset + 2] = z;
    data[offset + 3] = time;
  }

  return {
    update(now: number, flying: boolean, enabled: boolean, night: number, x: number, y: number, z: number) {
      if (!enabled) {
        active = mesh.visible = false;
        uniforms.count.value = 0;
        lastMove = -Infinity;
        return;
      }
      if (flying || active) {
        const prev = uniforms.last.value * 4;
        if (!active) {
          if (now - lastMove < AFTERGLOW_SECONDS && uniforms.count.value > 1) {
            // 스플라인이 땅에서 걸은 거리를 가로지르지 않도록 양쪽 끝을 따로 닫는다.
            for (let i = 0; i < 2; i++) appendPoint(data[prev]!, data[prev + 1]!, data[prev + 2]!, -lastMove);
            for (let i = 0; i < 2; i++) appendPoint(x, y, z, -now);
          } else {
            uniforms.count.value = 0;
          }
          nextSample = now;
        }
        const moved = Math.hypot(x - data[prev]!, y - data[prev + 1]!, z - data[prev + 2]!);
        if (!active || moved > 0.015 || !flying) {
          // 호버의 미세한 상하 움직임이 이륙과 전진 사이에 한 점으로 뭉치지 않게 한다.
          const anchor = ((uniforms.last.value + HISTORY_SIZE - 1) % HISTORY_SIZE) * 4;
          const distance = Math.hypot(x - data[anchor]!, y - data[anchor + 1]!, z - data[anchor + 2]!);
          if (!active || uniforms.count.value < 2 || (now >= nextSample && distance > 2.6)) {
            appendPoint(x, y, z, now);
            nextSample = now + 0.05;
          } else {
            data[prev] = x;
            data[prev + 1] = y;
            data[prev + 2] = z;
            data[prev + 3] = now;
          }
          history.needsUpdate = true;
          lastMove = now;
        }
      }
      active = flying;
      uniforms.now.value = now;
      uniforms.night.value = night;
      mesh.visible = uniforms.count.value > 1 && now - lastMove < AFTERGLOW_SECONDS;
      if (mesh.visible) geometry.setDrawRange(0, (uniforms.count.value + 1) * (CURVE_STEPS + 1) * 6);
    },
    dispose() {
      scene.remove(mesh);
      history.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
