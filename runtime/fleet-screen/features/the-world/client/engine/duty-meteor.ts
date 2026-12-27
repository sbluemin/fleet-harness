import {
  DoubleSide, Float32BufferAttribute, GLSL3, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, ShaderMaterial, type Scene, Vector3,
} from "three";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";

// 해군기지 배치의 착륙장 중심과 수직 진입 높이(m). 60m 사령부 위로 20m를 비운다.
export const DUTY_LANDING = { x: 356, z: -36, approachHeight: 80 } as const;
export const FLIGHT_SECONDS = 6;
export const AFTERGLOW_SECONDS = 10;

export function dutyArc(from: Vector3, to: Vector3, lane: number) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dz);
  const bend = (42 + lane * 12) / Math.max(1, distance);
  const lift = new Vector3(-dz * bend, 142 + Math.min(80, distance * 0.14) + lane * 9, dx * bend);
  // 4t(1-t) * lift.y가 진입 높이에 도달하는 첫 시각. 귀환 시에도 같은 통로로 이륙한다.
  const vertical = (1 - Math.sqrt(1 - Math.min(0.8, DUTY_LANDING.approachHeight / lift.y))) / 2;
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
const vertexShader = /* glsl */ `
in vec4 originTime;
in vec3 destination;
in vec4 lift;
in float kind;
out vec2 coord;
out float ribbonWidth;
out float age;
out float visibility;
flat out float part;
const float flight = ${FLIGHT_SECONDS.toFixed(1)};

void main() {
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
  point.y += 0.68;
  vec4 mv = modelViewMatrix * vec4(point, 1.);
  float d = length(mv.xyz);
  float unit = max(0.38, d * 0.0021);
  float rise = smoothstep(0., 0.19, arc);
  visibility = smoothstep(2., 7., d);
  part = kind;
  age = clock - t * flight;
  coord = position.xy;
  ribbonWidth = 1.;
  if (kind < 0.5) {
    float speed = 6. * u * (1. - u) / (1. - 2. * lift.w);
    vec3 velocity = path * speed;
    velocity.xz += lift.xz * (4. - 8. * s) * speed;
    velocity.y += lift.y * (4. - 8. * t);
    vec3 tangent = mat3(modelViewMatrix) * velocity;
    vec2 axis = tangent.xy * (-mv.z) + mv.xy * tangent.z;
    vec2 normal = normalize(vec2(-axis.y, axis.x) + vec2(0.00001));
    float width = min(d * 0.06, (1.2 + 10.6 * rise) * (unit + 0.54));
    mv.xy += normal * position.x * width;
    // 폭이 급변하는 이륙·착지 구간에서도 삼각형의 대각선을 따라 중심선이 꺾이지 않도록 거리로 보간한다.
    coord.x *= width;
    ribbonWidth = width;
    coord.y = t;
    visibility *= smoothstep(0., 0.032, min(t, 1. - t));
  } else if (kind < 1.5) {
    float seed = position.z * 1281.;
    float size = fract(seed * 31.72);
    float spread = (0.6 + 8.8 * rise) * (unit + 0.65) * (0.35 + min(age, 4.) * 0.36);
    mv.xy += vec2(sin(seed), cos(seed * 1.7)) * spread;
    mv.y -= age * age * 0.19;
    mv.xy += position.xy * unit * (1.25 + 5.6 * pow(size, 6.));
    visibility *= step(position.z, head) * (0.58 + 0.42 * sin(seed + age * 4.));
  } else {
    float burst = 1. + 0.75 * exp(-abs(clock - flight) * 3.);
    mv.xy += position.xy * min(d * 0.125, (unit + 0.14) * 25. * burst);
    visibility *= smoothstep(0., 0.35, clock) * (1. - smoothstep(0., 1., age));
  }
  gl_Position = projectionMatrix * mv;
}
`;

const fragmentShader = /* glsl */ `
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
    color += core * vec3(4.5, 3.0, 1.65);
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
  fragColor = vec4(color, min(1., alpha) * visibility * fade);
  ${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export function createDutyMeteors(scene: Scene) {
  const geometry = new InstancedBufferGeometry();
  const vertices: number[] = [];
  const indices: number[] = [];
  const parts: number[] = [];
  const quad = (start: number) => indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3);
  for (let i = 0; i <= 128; i++) {
    vertices.push(-1, 0, i / 128, 1, 0, i / 128);
    parts.push(0, 0);
    if (i < 128) quad(i * 2);
  }
  for (let i = 0; i <= 192; i++) {
    const t = i / 192;
    const kind = i === 192 ? 2 : 1;
    quad(parts.length);
    vertices.push(-1, -1, t, 1, -1, t, -1, 1, t, 1, 1, t);
    parts.push(kind, kind, kind, kind);
  }
  geometry.setIndex(indices);
  geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
  geometry.setAttribute("kind", new Float32BufferAttribute(parts, 1));
  const capacity = 64;
  const origins = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  const ends = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  const lifts = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  geometry.setAttribute("originTime", origins);
  geometry.setAttribute("destination", ends);
  geometry.setAttribute("lift", lifts);
  const material = new ShaderMaterial({
    glslVersion: GLSL3, vertexShader, fragmentShader,
    transparent: true, depthWrite: false, side: DoubleSide, forceSinglePass: true,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 5;
  scene.add(mesh);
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
