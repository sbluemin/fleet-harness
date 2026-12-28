import {
  BackSide, BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, GLSL3, Group,
  LineSegments, Mesh, type Object3D, Points, ShaderMaterial, SphereGeometry, Vector2, Vector3, Vector4,
} from "three";
import { deriveSeaMaterial } from "../../engine/regions/harbor/harbor-sea.js";
import { WORLD_WATER_Y } from "../../engine/regions/region-layout.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../../engine/meadow-shaders.js";
import { LANE_Z, SURF_WAVE_GLSL, smooth, surfHeight, tunnelZ } from "./surf-course.js";
import type { SurfState } from "./surf-ride.js";

/** 놀이할 때만 켜는 바다: 너울, 물보라, 파도 터널, 폭풍. 평소 바다는 그대로 둔다. */

const NOISE = /* glsl */ `
float sHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x), mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

function axis(start: number, bands: readonly (readonly [end: number, step: number])[]): number[] {
  const out = [start];
  let at = start;
  for (const [end, step] of bands) {
    const n = Math.max(1, Math.round((end - at) / step));
    for (let i = 1; i <= n; i += 1) out.push(at + ((end - at) * i) / n);
    at = end;
  }
  return out;
}

function grid(xs: readonly number[], zs: readonly number[]): BufferGeometry {
  const positions = new Float32Array(xs.length * zs.length * 3);
  const indices: number[] = [];
  let k = 0;
  for (let i = 0; i < xs.length; i += 1) {
    for (let j = 0; j < zs.length; j += 1) {
      positions.set([xs[i]!, WORLD_WATER_Y, zs[j]!], k);
      k += 3;
      if (i + 1 < xs.length && j + 1 < zs.length) {
        const a = i * zs.length + j;
        const b = a + zs.length;
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(positions, 3));
  geo.setIndex(indices);
  return geo;
}

const SEA_VERTEX = /* glsl */ `
uniform float uTime;
uniform vec2 uRim;
out vec3 vWorld;
out vec3 vSea;
out vec3 vWave;
out float vRim;
${SURF_WAVE_GLSL}
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  float h = surfHeight(wp.xz);
  float dx = surfHeight(wp.xz + vec2(0.7, 0.0)) - surfHeight(wp.xz - vec2(0.7, 0.0));
  float dz = surfHeight(wp.xz + vec2(0.0, 0.9)) - surfHeight(wp.xz - vec2(0.0, 0.9));
  float swell = sin(wp.x * 0.21 + uTime * 0.85 + sin(wp.z * 0.07) * 1.6) * 0.062
    + sin(wp.z * 0.34 - wp.x * 0.16 + uTime * 1.25) * 0.034;
  wp.y += h + swell;
  vWave = vec3(-dx / 1.4, h / max(uSwell.x, 0.01), -dz / 1.8);
  vec2 far = abs(wp.xz - vec2(uReach.x, ${LANE_Z.toFixed(1)})) / uRim;
  vRim = (1.0 - smoothstep(0.82, 1.0, max(far.x, far.y))) * smoothstep(0.0, 0.25, uReach.y);
  vWorld = wp.xyz;
  vSea = vec3(60.0, 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/** 앞바다 셰이더에 파도의 기울기, 비치는 물마루, 흘러내리는 포말을 더한다. */
function waveFragment(source: string): string {
  const swap = (text: string, from: string, to: string): string => {
    // 바다 셰이더가 바뀌어도 놀이는 시작되게 하고, 빠진 표현만 알린다.
    if (!text.includes(from)) console.warn(`[the-world] Surf wave shader: missing "${from}"`);
    return text.replace(from, to);
  };
  let out = swap(source, "in vec3 vSea;", "in vec3 vSea;\nin vec3 vWave;\nin float vRim;");
  out = swap(out, "vec3 N = normalize(vec3(-chop * 0.16, 1.0, (n2 - n1) * 0.24));",
    "vec3 N = normalize(vec3(-chop * 0.16 + vWave.x, 1.0, (n2 - n1) * 0.24 + vWave.z));");
  out = swap(out, "  vec3 foamCol = mix(mix(vec3(0.95, 0.99, 0.98)", `
  float lift = clamp(vWave.y, 0.0, 1.2);
  // 해안 쪽 앞면은 어둡게 파이고 마루 밑은 햇빛이 비쳐 옥빛이 된다.
  float face = clamp(-vWave.x * 2.4, 0.0, 1.0);
  vec3 glass = mix(vec3(0.05, 0.66, 0.66), vec3(0.03, 0.20, 0.34), night);
  col = mix(col, col * 0.62, face * (1.0 - lift) * 0.7);
  col = mix(col, glass, smoothstep(0.22, 0.85, lift) * (0.62 + 0.26 * face));
  float lacework = vnoise(vec2(p.x * 0.9 + lift * 3.0, p.y * 0.55)) * 0.6 + n3 * 0.4;
  float cap = smoothstep(0.80, 0.93, lift + (lacework - 0.5) * 0.34);
  float streaks = smoothstep(0.55, 0.78, vnoise(vec2(p.y * 1.3, p.x * 0.16 + uTime * 0.5))) * smoothstep(0.5, 0.85, lift) * 0.34;
  float bubbles = mix(1.0, smoothstep(0.20, 0.62, vnoise(p * 1.7 + n1 * 2.0) * 0.6 + n3 * 0.4), 0.72 * fine);
  foam = max(foam, max(cap * bubbles * mix(1.0, 0.8, night), streaks * mid));
  vec3 foamCol = mix(mix(vec3(0.95, 0.99, 0.98)`);
  // 가까이서 보는 폭풍의 빗방울은 크기와 짙기를 섞어 같은 무늬가 깔린 것처럼 보이지 않게 한다.
  out = swap(out, "vec2 rp = p * 1.5;", "vec2 rp = p * 2.1 + vec2(n1, n2) * 1.6;");
  out = swap(out, "- ph * 0.42)) * (1.0 - ph)", "- ph * (0.07 + 0.36 * rnd.y * rnd.y))) * (1.0 - ph)");
  out = swap(out, "ring * uRain * fine * 0.5);", "ring * uRain * fine * 0.34 * smoothstep(0.35, 1.0, rnd.x));");
  return swap(out, "fragColor = vec4(col, alpha * horizon);", "fragColor = vec4(col, max(alpha, 0.99) * horizon * vRim);");
}

const TUNNEL_VERTEX = /* glsl */ `
in vec2 aShell; // 길이 방향 0~1, 단면 0~2
uniform vec4 uTunnel; // x0, x1, 무너진 x, 시간
uniform float uTunnelPower;
out vec3 vPos;
out vec2 vShell;
out float vFall;
out float vTheta;
out vec3 vN;
float rise(float a, float b, float v) { float t = clamp((v - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float midline(float u) { return ${LANE_Z.toFixed(1)} + 7.0 * sin(u * 6.2831853) * rise(0.0, 0.12, u) * rise(1.0, 0.88, u); }
vec3 shell(float u, float q, out float fall, out float theta) {
  float x = mix(uTunnel.x + 16.0, uTunnel.y - 10.0, u);
  float along = clamp((uTunnel.x - x) / (uTunnel.x - uTunnel.y), 0.0, 1.0);
  fall = smoothstep(-1.0, 9.0, x - uTunnel.z);
  float open = rise(0.0, 0.17, u) * (1.0 - rise(0.86, 1.0, u));
  float curl = open * (1.0 - fall * 0.75);
  float tall = mix(0.10, 1.0, open) * mix(1.0, 0.16, fall) * uTunnelPower;
  float span = mix(1.5, 4.35, curl);
  float wob = sin(x * 0.31 + uTunnel.w * 2.1) * 0.16 + sin(x * 0.83 - uTunnel.w * 3.0 + q * 4.0) * 0.07;
  vec2 c;
  if (q <= 1.0) {
    theta = -0.86 + span * q;
    c = vec2(cos(theta) * (5.3 + wob), 2.7 + sin(theta) * (3.8 + wob));
  } else {
    float k = min(1.0, (q - 1.0) / 0.72);
    theta = mix(-0.86 + span, 0.72, k);
    float thick = mix(0.05, 1.5, sin(min(1.0, k * 1.6) * 1.57));
    c = vec2(cos(theta) * (5.3 + thick + wob), 2.7 + sin(theta) * (3.8 + thick + wob));
    float slope = clamp((q - 1.72) / 0.28, 0.0, 1.0);
    c = mix(c, vec2(19.0, -0.4), slope);
    c.y = mix(c.y, -0.4 + pow(1.0 - slope, 1.7) * 6.9, step(0.001, slope) * 0.6);
  }
  return vec3(x, ${WORLD_WATER_Y.toFixed(3)} + c.y * tall - 0.3 * (1.0 - tall), midline(along) + c.x);
}
void main() {
  float f;
  float t;
  vec3 a = shell(aShell.x + 0.004, aShell.y, f, t);
  vec3 b = shell(aShell.x, min(2.0, aShell.y + 0.02), f, t);
  vec3 p = shell(aShell.x, aShell.y, vFall, vTheta);
  vN = normalize(cross(a - p, b - p) + vec3(0.0, 1e-5, 0.0));
  vPos = p;
  vShell = aShell;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const TUNNEL_FRAGMENT = /* glsl */ `
in vec3 vPos;
in vec2 vShell;
in float vFall;
in float vTheta;
in vec3 vN;
out vec4 fragColor;
uniform vec4 uTunnel;
uniform float uDark;
uniform float uFlash;
${NOISE}
void main() {
  float inner = 1.0 - step(1.0, vShell.y);
  // 물은 벽을 타고 올라 지붕을 넘어 떨어진다.
  float flow = vShell.y * 11.0 - uTunnel.w * 5.2;
  float strand = sNoise(vec2(vPos.x * 1.5 + flow * 0.12, flow * 0.55));
  float fine = sNoise(vec2(vPos.x * 5.0, flow * 1.3));
  vec3 V = normalize(cameraPosition - vPos);
  vec3 N = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  float rim = pow(1.0 - abs(dot(N, V)), 2.2);
  float roof = smoothstep(0.2, 1.9, vTheta) * inner;
  vec3 deep = mix(vec3(0.015, 0.21, 0.34), vec3(0.010, 0.075, 0.15), uDark);
  vec3 lit = mix(vec3(0.13, 0.78, 0.74), vec3(0.05, 0.44, 0.52), uDark);
  vec3 col = mix(deep, lit, 0.18 + roof * 0.62 + strand * 0.24);
  col += mix(vec3(0.35, 0.75, 0.70), vec3(0.10, 0.42, 0.50), uDark) * pow(strand, 5.0) * 0.9;
  col = mix(col, vec3(0.62, 0.92, 0.95) * mix(1.0, 0.5, uDark), rim * 0.35);
  float lip = smoothstep(0.80, 1.0, vShell.y) * (1.0 - smoothstep(1.0, 1.35, vShell.y));
  float foam = smoothstep(0.46, 0.74, fine * 0.5 + strand * 0.35 + lip * 0.42);
  foam = max(foam * smoothstep(0.05, 0.5, lip + 0.12), vFall * smoothstep(0.16, 0.55, fine + vFall * 0.35));
  foam = max(foam, smoothstep(0.62, 0.86, fine * 0.6 + strand * 0.4) * 0.42);
  foam = max(foam, (1.0 - smoothstep(0.0, 0.10, vShell.y)) * smoothstep(0.35, 0.7, fine) * 0.8);
  col = mix(col, mix(vec3(0.93, 0.99, 0.99), vec3(0.46, 0.68, 0.78), uDark), clamp(foam, 0.0, 1.0));
  col += vec3(0.55, 0.65, 0.85) * uFlash * (0.25 + foam * 0.5);
  float alpha = mix(1.0, 0.90 - roof * 0.12, inner) + foam;
  alpha *= smoothstep(0.0, 0.03, vShell.x) * (1.0 - smoothstep(0.97, 1.0, vShell.x)) * (1.0 - smoothstep(1.86, 2.0, vShell.y));
  if (alpha < 0.02) discard;
  fragColor = vec4(col, min(1.0, alpha));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const STORM_FRAGMENT = /* glsl */ `
in vec3 vDir;
out vec4 fragColor;
uniform float uPower;
uniform float uClock;
uniform float uFlash;
${NOISE}
void main() {
  vec3 d = normalize(vDir);
  vec2 q = d.xz / (0.22 + abs(d.y)) * 1.1;
  float cloud = sNoise(q + vec2(uClock * 0.10, uClock * 0.03)) * 0.6 + sNoise(q * 2.3 - uClock * 0.07) * 0.4;
  vec3 col = mix(vec3(0.045, 0.075, 0.125), vec3(0.012, 0.022, 0.052), smoothstep(0.0, 0.5, d.y));
  col += vec3(0.040, 0.060, 0.085) * cloud * smoothstep(-0.02, 0.35, d.y);
  col += vec3(0.42, 0.50, 0.70) * uFlash * (0.25 + cloud * cloud);
  fragColor = vec4(col, uPower * mix(0.93, 0.98, cloud));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const TRAIL = 56;
const DROPS = 220;
const RAIN = 520;

export interface SurfWater {
  readonly root: Group;
  /** 낮에도 터널 안팎을 어둡게 하는 폭풍의 세기(0~1). */
  readonly storm: number;
  readonly flash: number;
  begin(state: SurfState, scene: Object3D): void;
  splash(x: number, y: number, z: number, count: number, power: number): void;
  update(state: SurfState, dt: number, night: number, camera: { x: number; y: number; z: number }, reduced: boolean): void;
  end(): void;
  dispose(): void;
}

export function createSurfWater(): SurfWater {
  const root = new Group();
  root.name = "surf-water";
  root.visible = false;

  const swell = new Vector4();
  const reach = new Vector4();
  const seaUniforms = {
    uSwell: { value: swell }, uReach: { value: reach }, uRim: { value: new Vector2(200, 47) },
    uNight: { value: 0 }, uRain: { value: 0 },
  };
  // 파도가 이는 물길은 촘촘하고, 폭풍 때만 쓰는 둘레는 성기다.
  const laneGeo = grid(axis(-200, [[-90, 2.6], [36, 1.15], [70, 2.6]]), axis(LANE_Z - 47, [[LANE_Z + 47, 1.9]]));
  const stormGeo = grid(
    axis(-250, [[-200, 25], [-90, 2.6], [36, 1.15], [70, 2.6], [250, 30]]),
    axis(LANE_Z - 250, [[LANE_Z - 47, 34], [LANE_Z + 47, 1.9], [LANE_Z + 250, 34]]),
  );
  let sea: Mesh<BufferGeometry, ShaderMaterial> | null = null;

  const shells: number[] = [];
  const shellIndex: number[] = [];
  const LONG = 96;
  const ROUND = 46;
  for (let i = 0; i <= LONG; i += 1) {
    for (let j = 0; j <= ROUND; j += 1) {
      shells.push(i / LONG, (j / ROUND) * 2);
      if (i < LONG && j < ROUND) {
        const a = i * (ROUND + 1) + j;
        const b = a + ROUND + 1;
        shellIndex.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const tunnelGeo = new BufferGeometry();
  tunnelGeo.setAttribute("position", new BufferAttribute(new Float32Array((shells.length / 2) * 3), 3));
  tunnelGeo.setAttribute("aShell", new BufferAttribute(new Float32Array(shells), 2));
  tunnelGeo.setIndex(shellIndex);
  const tunnelMat = new ShaderMaterial({
    glslVersion: GLSL3, side: DoubleSide, transparent: true, vertexShader: TUNNEL_VERTEX, fragmentShader: TUNNEL_FRAGMENT,
    uniforms: {
      uTunnel: { value: new Vector4() }, uTunnelPower: { value: 0 }, uDark: { value: 0 }, uFlash: { value: 0 },
    },
  });
  const tunnel = new Mesh(tunnelGeo, tunnelMat);
  tunnel.frustumCulled = false;
  tunnel.renderOrder = 2;

  const stormMat = new ShaderMaterial({
    glslVersion: GLSL3, side: BackSide, transparent: true, depthWrite: false,
    uniforms: { uPower: { value: 0 }, uClock: { value: 0 }, uFlash: { value: 0 } },
    vertexShader: "out vec3 vDir;\nvoid main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: STORM_FRAGMENT,
  });
  const dome = new Mesh(new SphereGeometry(196, 32, 20), stormMat);
  dome.renderOrder = 3;
  dome.frustumCulled = false;

  const rainPos = new Float32Array(RAIN * 6);
  for (let i = 0; i < RAIN; i += 1) {
    const x = Math.random() * 44;
    const y = Math.random() * 20;
    const z = Math.random() * 44;
    rainPos.set([x, y, z, x, y, z], i * 6);
  }
  const rainEnd = new Float32Array(RAIN * 2).map((_, i) => i % 2);
  const rainGeo = new BufferGeometry();
  rainGeo.setAttribute("position", new BufferAttribute(rainPos, 3));
  rainGeo.setAttribute("aEnd", new BufferAttribute(rainEnd, 1));
  const rainMat = new ShaderMaterial({
    glslVersion: GLSL3, transparent: true, depthWrite: false,
    uniforms: { uClock: { value: 0 }, uPower: { value: 0 }, uEye: { value: new Vector3() } },
    vertexShader: `
      in float aEnd; uniform float uClock; uniform vec3 uEye; out float vA;
      void main() {
        vec3 p = position + vec3(uClock * 9.0, -uClock * 26.0, 0.0);
        vec3 box = vec3(44.0, 20.0, 44.0);
        p = uEye - box * 0.5 + mod(p - uEye, box);
        vA = 1.0 - aEnd;
        p += aEnd * vec3(-0.24, 0.72, 0.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: "in float vA; uniform float uPower; out vec4 fragColor; void main() { fragColor = vec4(0.62, 0.74, 0.86, 0.34 * vA * uPower); }",
  });
  const rain = new LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.renderOrder = 6;

  // 보드가 가른 물길. 두 줄로 벌어지며 사라진다.
  const wakePos = new BufferAttribute(new Float32Array(TRAIL * 4 * 3), 3).setUsage(DynamicDrawUsage);
  const wakeUv = new BufferAttribute(new Float32Array(TRAIL * 4 * 3), 3).setUsage(DynamicDrawUsage);
  const wakeGeo = new BufferGeometry();
  wakeGeo.setAttribute("position", wakePos);
  wakeGeo.setAttribute("aWake", wakeUv);
  const wakeIndex: number[] = [];
  for (let i = 0; i + 1 < TRAIL; i += 1) {
    for (const side of [0, 2]) {
      const a = i * 4 + side;
      wakeIndex.push(a, a + 1, a + 4, a + 4, a + 1, a + 5);
    }
  }
  wakeGeo.setIndex(wakeIndex);
  const wakeMat = new ShaderMaterial({
    glslVersion: GLSL3, transparent: true, depthWrite: false, side: DoubleSide,
    uniforms: { uDark: { value: 0 } },
    vertexShader: "in vec3 aWake; out vec3 vW; out vec2 vP; void main() { vW = aWake; vP = position.xz; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      in vec3 vW; in vec2 vP; out vec4 fragColor; uniform float uDark;
      ${NOISE}
      void main() {
        float n = sNoise(vP * 2.6) * 0.6 + sNoise(vP * 6.1) * 0.4;
        float edge = 1.0 - abs(vW.x * 2.0 - 1.0);
        float a = smoothstep(0.30, 0.68, n * 0.7 + edge * 0.55 - vW.y * 0.5) * (1.0 - vW.y) * vW.z;
        if (a < 0.02) discard;
        fragColor = vec4(mix(vec3(0.95, 0.99, 1.0), vec3(0.42, 0.62, 0.74), uDark), a * 0.92);
      ${GLSL3_TONEMAP_AND_COLORSPACE}
      }`,
  });
  const wake = new Mesh(wakeGeo, wakeMat);
  wake.frustumCulled = false;
  wake.renderOrder = 4;
  const trail: { x: number; z: number; dx: number; dz: number; on: number }[] = [];
  let trailClock = 0;

  const dropPos = new BufferAttribute(new Float32Array(DROPS * 3), 3).setUsage(DynamicDrawUsage);
  const dropLife = new BufferAttribute(new Float32Array(DROPS), 1).setUsage(DynamicDrawUsage);
  const dropGeo = new BufferGeometry();
  dropGeo.setAttribute("position", dropPos);
  dropGeo.setAttribute("aLife", dropLife);
  const velocity = new Float32Array(DROPS * 3);
  const dropMat = new ShaderMaterial({
    glslVersion: GLSL3, transparent: true, depthWrite: false,
    uniforms: { uDark: { value: 0 } },
    vertexShader: `
      in float aLife; out float vLife;
      void main() {
        vLife = aLife;
        vec4 mv = viewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aLife <= 0.0 ? 0.0 : clamp((90.0 + 150.0 * (1.0 - aLife)) / -mv.z, 1.5, 34.0);
      }`,
    fragmentShader: `
      in float vLife; out vec4 fragColor; uniform float uDark;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        if (d > 1.0 || vLife <= 0.0) discard;
        fragColor = vec4(mix(vec3(0.93, 0.99, 1.0), vec3(0.50, 0.70, 0.82), uDark), (1.0 - d * d) * min(1.0, vLife * 1.6) * 0.72);
      ${GLSL3_TONEMAP_AND_COLORSPACE}
      }`,
  });
  const drops = new Points(dropGeo, dropMat);
  drops.frustumCulled = false;
  drops.renderOrder = 5;
  let dropAt = 0;

  root.add(tunnel, dome, rain, wake, drops);

  let storm = 0;
  let flash = 0;
  let nextFlash = 3;
  let sprayDue = 0;

  function drop(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number): void {
    dropPos.setXYZ(dropAt, x, y, z);
    dropLife.setX(dropAt, life);
    velocity.set([vx, vy, vz], dropAt * 3);
    dropAt = (dropAt + 1) % DROPS;
  }

  function updateWake(s: SurfState, dt: number): void {
    trailClock += dt;
    if (trailClock > 0.035 && s.phase !== "count") {
      trailClock = 0;
      trail.unshift({ x: s.x + 0.7, z: s.z, dx: -Math.sin(s.heading), dz: Math.cos(s.heading), on: s.airborne ? 0 : 1 });
      if (trail.length > TRAIL) trail.length = TRAIL;
    }
    for (let i = 0; i < TRAIL; i += 1) {
      const p = trail[i];
      const age = i / (TRAIL - 1);
      for (let k = 0; k < 4; k += 1) {
        const at = i * 4 + k;
        if (!p) {
          wakePos.setXYZ(at, s.x, -50, s.z);
          wakeUv.setXYZ(at, 0, 1, 0);
          continue;
        }
        const side = k < 2 ? -1 : 1;
        const spread = 0.12 + age * 2.5;
        const width = 0.24 + age * 0.9;
        const off = side * (spread + (k % 2 ? width : 0));
        const x = p.x + p.dx * off;
        const z = p.z + p.dz * off;
        wakePos.setXYZ(at, x, WORLD_WATER_Y + surfHeight(s.waves, x, z) + 0.09, z);
        wakeUv.setXYZ(at, k % 2, age, p.on);
      }
    }
    wakePos.needsUpdate = wakeUv.needsUpdate = true;
  }

  return {
    root,
    get storm() { return storm; },
    get flash() { return flash; },
    begin(state, scene) {
      const derived = deriveSeaMaterial(scene, { vertexShader: SEA_VERTEX, fragment: waveFragment, uniforms: seaUniforms });
      if (sea) {
        root.remove(sea);
        sea.material.dispose();
        sea = null;
      }
      const storming = state.stage.storm;
      if (derived) {
        sea = new Mesh(storming ? stormGeo : laneGeo, derived);
        sea.frustumCulled = false;
        sea.renderOrder = 1;
        root.add(sea);
      }
      seaUniforms.uRim.value.set(storming ? 250 : 200, 47);
      tunnel.visible = state.stage.tunnel !== null;
      dome.visible = rain.visible = storming;
      trail.length = 0;
      dropLife.array.fill(0);
      storm = flash = 0;
      nextFlash = 3;
      root.visible = true;
    },
    splash(x, y, z, count, power) {
      for (let i = 0; i < count; i += 1) {
        const a = Math.random() * Math.PI * 2;
        const r = (0.4 + Math.random()) * power;
        drop(x + Math.cos(a) * 0.5, y + 0.1, z + Math.sin(a) * 0.5, Math.cos(a) * r - 3, (0.8 + Math.random() * 1.3) * power, Math.sin(a) * r, 0.6 + Math.random() * 0.6);
      }
    },
    update(s, dt, night, camera, reduced) {
      const { stage, waves } = s;
      swell.set(stage.amp, stage.length, stage.waveSpeed, waves.time);
      reach.set(waves.focusX, waves.power, stage.tunnel?.x0 ?? 0, stage.tunnel?.x1 ?? 0);
      // 폭풍은 부두가 가까워지면 걷히고, 항구의 원래 하늘로 돌아온다.
      storm = stage.storm ? smooth(0, 1, waves.power * 1.2) * smooth(590, 690, s.x) : 0;
      flash = Math.max(0, flash - dt * 3.4);
      if (storm > 0.5 && !reduced) {
        nextFlash -= dt;
        if (nextFlash <= 0) {
          flash = 0.8;
          nextFlash = 3.5 + Math.random() * 5;
        }
      }
      const dark = Math.max(night, storm * 0.88);
      seaUniforms.uNight.value = dark;
      seaUniforms.uRain.value = storm * 0.9;
      if (sea) {
        sea.position.x = Math.round(s.x / 1.15) * 1.15;
        if (stage.storm) seaUniforms.uRim.value.y = 47 + 203 * storm;
      }
      if (stage.tunnel) {
        const u = tunnelMat.uniforms;
        (u["uTunnel"]!.value as Vector4).set(stage.tunnel.x0, stage.tunnel.x1, s.collapseX ?? stage.tunnel.x0 + 60, s.clock);
        u["uTunnelPower"]!.value = waves.power;
        u["uDark"]!.value = dark;
        u["uFlash"]!.value = flash;
        tunnel.visible = s.x > stage.tunnel.x1 - 60 && s.x < stage.tunnel.x0 + 230;
        if (s.collapseX !== null && !s.tunnelClear && Math.random() < dt * 60) {
          const z = tunnelZ(stage, s.collapseX);
          for (let i = 0; i < 2; i += 1) drop(s.collapseX, 0.6 + Math.random() * 3, z + (Math.random() - 0.5) * 8, -9 - Math.random() * 5, 2 + Math.random() * 4, (Math.random() - 0.5) * 5, 0.9);
        }
      }
      dome.position.set(camera.x, 0, camera.z);
      stormMat.uniforms["uPower"]!.value = storm;
      stormMat.uniforms["uClock"]!.value = s.clock;
      stormMat.uniforms["uFlash"]!.value = flash;
      rainMat.uniforms["uClock"]!.value = s.clock;
      rainMat.uniforms["uPower"]!.value = storm;
      (rainMat.uniforms["uEye"]!.value as Vector3).set(camera.x, camera.y, camera.z);
      dome.visible = rain.visible = storm > 0.01;
      wakeMat.uniforms["uDark"]!.value = dropMat.uniforms["uDark"]!.value = dark;

      if (!s.airborne && s.speed > 5 && s.phase !== "count") {
        sprayDue += dt * (18 + Math.abs(s.heading) * 90) * (reduced ? 0.3 : 1);
        while (sprayDue >= 1) {
          sprayDue -= 1;
          const side = s.heading > 0.1 ? 1 : s.heading < -0.1 ? -1 : Math.random() < 0.5 ? -1 : 1;
          const force = 1.4 + Math.abs(s.heading) * 4.4;
          drop(s.x + 0.5 + Math.random() * 0.6, WORLD_WATER_Y + s.y + 0.08, s.z + side * 0.35, -s.speed * 0.35, 1 + Math.random() * force, side * force * (0.4 + Math.random() * 0.6), 0.45 + Math.random() * 0.4);
        }
      }
      for (let i = 0; i < DROPS; i += 1) {
        const life = dropLife.getX(i);
        if (life <= 0) continue;
        velocity[i * 3 + 1]! -= 11 * dt;
        dropPos.setXYZ(i, dropPos.getX(i) + velocity[i * 3]! * dt, dropPos.getY(i) + velocity[i * 3 + 1]! * dt, dropPos.getZ(i) + velocity[i * 3 + 2]! * dt);
        dropLife.setX(i, life - dt);
      }
      dropPos.needsUpdate = dropLife.needsUpdate = true;
      updateWake(s, dt);
    },
    end() {
      root.visible = false;
      storm = flash = 0;
    },
    dispose() {
      sea?.material.dispose();
      for (const g of [laneGeo, stormGeo, tunnelGeo, dome.geometry, rainGeo, wakeGeo, dropGeo]) g.dispose();
      for (const m of [tunnelMat, stormMat, rainMat, wakeMat, dropMat]) m.dispose();
    },
  };
}
