import {
  AdditiveBlending, BufferAttribute, BufferGeometry, GLSL3, Matrix4, Mesh, NoBlending, ShaderMaterial, Vector2, Vector3,
  type Texture,
} from "three";
import { BROOK_SHARED_GLSL, GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { createLakeMirror } from "./lake-mirror.js";
import { HALL, PIER, WATER, lamps, shoreRadius, waterWillows } from "./marsh-layout.js";

// The bank clips the outer two metres. Interpolate the shore coordinate
// across the fan so the lake and the walking field share one outline.
function lakeGeometry(): BufferGeometry {
  const vertices = [0, WATER, 0];
  const shore = [0];
  const indices = [];
  const sides = 144;
  for (let i = 0; i < sides; i++) {
    const a = i * 2 * Math.PI / sides;
    const r = shoreRadius(a);
    vertices.push((r + 2) * Math.cos(a), WATER, (r + 2) * Math.sin(a));
    shore.push((r + 2) / r);
    indices.push(0, (i + 1) % sides + 1, i + 1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(vertices), 3));
  geometry.setAttribute("aValue", new BufferAttribute(new Float32Array(shore), 1));
  geometry.setIndex(indices);
  return geometry;
}

// Both passes use the same program for each output color space. aValue
// carries distance to the bank on the lake and a phase seed on the points.
const vertexShader = /* glsl */ `
in float aValue;
uniform bool uSwarm;
uniform float uTime, uNight, uSnow;
uniform mat4 uMirrorMatrix;
out vec4 vMirror;
out vec3 vWorld, vColor;
out vec2 vLocal;
out float vShore, vLight;

void main() {
  vShore = aValue;
  vLocal = position.xz;
  vWorld = (modelMatrix * vec4(position, 1.)).xyz;
  vMirror = uMirrorMatrix * vec4(vWorld, 1.);
  if (!uSwarm) {
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.);
    return;
  }
  bool lamp = aValue < 0.;
  vec3 p = position;
  float t = 65. * aValue + uTime * (0.64 + aValue * 0.55);
  if (!lamp) p += vec3(0.95 * cos(t), 0.52 * sin(1.4 * t), 0.8 * sin(0.87 * t));
  vec4 mv = modelViewMatrix * vec4(p, 1.);
  float pulse = 0.5 + 0.5 * sin(2.3 * t);
  float glow = smoothstep(0.16, 0.77, uNight);
  vLight = glow * (lamp ? 0.54 : (0.15 + 0.85 * pulse * pulse) * (1. - uSnow));
  vLight *= 1. - smoothstep(55., 125., -mv.z);
  vColor = lamp ? vec3(1., 0.42, 0.065) : mix(vec3(0.48, 1., 0.18), vec3(1., 0.83, 0.11), aValue);
  gl_Position = projectionMatrix * mv;
  float size = lamp ? 2700. : 510. + pulse * 300.;
  gl_PointSize = clamp(size / max(-mv.z, 1.), 6., lamp ? 150. : 72.);
}
`;

const fragmentShader = /* glsl */ `
in vec4 vMirror;
in vec3 vWorld, vColor;
in vec2 vLocal;
in float vShore, vLight;
uniform bool uSwarm;
uniform float uTime, uNight, uRain, uSnow;
uniform vec3 uSunDir, uAtmoColor;
uniform vec3 uTrees[${waterWillows.length}];
uniform vec2 uLamps[${lamps.length}];
uniform sampler2D uMirror;
uniform float uMirrorAmount;
out vec4 fragColor;
${BROOK_SHARED_GLSL}

vec4 glowPoint() {
  vec2 d = gl_PointCoord * 2. - 1.;
  float r = dot(d, d);
  float core = 1. - smoothstep(0.005, 0.05, r);
  float halo = exp(-5.5 * r);
  return vec4(vColor + 0.36 * core, vLight * (core + 0.5 * halo));
}

// Slope of a ring spreading from one random spot in each cell.
vec2 ring(vec2 p, float rate, float density) {
  vec2 cell = floor(p);
  vec2 seed = hash22(cell);
  float age = uTime * rate + seed.x * 7.;
  float turn = floor(age);
  age -= turn;
  vec2 d = p - cell - 0.3 - 0.4 * hash22(cell + turn * 3.7);
  float r = length(d);
  float band = r - age * 0.3;
  float wave = sin(band * 60.) * exp(-band * band * 420.) * (1. - age);
  return d / max(r, 0.001) * wave * step(fract(seed.y * 9.1 + turn * 0.37), density);
}

vec4 water() {
  vec2 p = vWorld.xz;
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 up = vec3(0., 1., 0.);
  float shore = vShore * vShore;
  float ice = smoothstep(0.05, 0.9, uSnow);
  float away = distance(cameraPosition, vWorld);
  vec3 col = vec3(0.);
  float ripple = 0.;
  vec2 slope = vec2(0.);
  if (ice < 1.) {
    float night = brookNight();
    float dusk = brookDusk();
    // Metres from the bank. The bed falls away as gently as the walking field does.
    float inside = length(vLocal) * (1. / max(vShore, 0.02) - 1.) + (vnoise(p * 0.55) - 0.5) * 1.5;
    float depth = clamp(inside * 0.15, 0., 2.);

    // Long lazy swell everywhere. A slow breeze roughens patches and leaves the rest glassy.
    float breeze = smoothstep(0.36, 0.72, vnoise(p * 0.045 + vec2(uTime * 0.12, -uTime * 0.07)));
    float bend = 2.4 * vnoise(p * 0.21 + 4.);
    float near = 1. - smoothstep(18., 70., away);
    slope += vec2(0.8, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 0.9 + uTime * 1.9 + bend) * 0.016;
    slope += vec2(-0.45, 0.89) * cos(dot(p, vec2(-0.45, 0.89)) * 1.7 - uTime * 2.5 + bend * 1.7) * 0.014;
    slope += vec2(0.97, -0.26) * cos(dot(p, vec2(0.97, -0.26)) * 3.9 + uTime * 4.1 + bend * 3.) * 0.02 * (0.3 + breeze) * near;
    vec2 q = p * 1.9 + vec2(uTime * 0.9, uTime * 0.55);
    float at = vnoise(q);
    vec2 fine = vec2(vnoise(q + vec2(0.35, 0.)) - at, vnoise(q + vec2(0., 0.35)) - at);
    slope += fine * (0.035 + 0.17 * breeze) * mix(0.35, 1., near);
    // Midges and fish break the still water now and then. Rain covers it.
    slope += ring(p * 0.34, 0.5, 0.12) * 0.14 * near;
    if (uRain > 0.01) slope += (ring(p * 1.3, 2.6, 0.9) + ring(p * 1.9 + 5.3, 3.1, 0.9)) * 0.22 * uRain * near;
    vec3 N = normalize(vec3(-slope.x, 1., -slope.y));
    ripple = clamp(0.35 + fine.x * 2.4 + fine.y * 1.6, 0., 1.);

    // Sand and pebbles show through the shallows, then the water closes over them.
    vec2 under = p + slope * depth * 5. - V.xz / max(V.y, 0.25) * depth * 0.3;
    float speck = brookPebble(under);
    vec3 bed = mix(vec3(0.33, 0.27, 0.15), vec3(0.58, 0.49, 0.30), vnoise(under * 1.7));
    bed = mix(bed, vec3(0.20, 0.21, 0.15), smoothstep(0.55, 0.85, speck) * 0.6);
    bed = mix(bed, vec3(0.07, 0.17, 0.05), smoothstep(0.50, 0.78, vnoise(under * 0.8 + 9.)) * smoothstep(0.15, 0.6, depth) * 0.8);
    if (depth < 1.1 && night < 0.9) {
      float lace = 1. - smoothstep(0.02, 0.2, cellEdge(under * 0.85 + slope * 5. + uTime * 0.12));
      bed += vec3(0.55, 0.56, 0.36) * lace * lace * smoothstep(0.03, 0.25, depth) * (1. - depth / 1.1) * (1. - night);
    }
    bed *= mix(vec3(1.), vec3(0.62, 0.86, 0.72), smoothstep(0., 0.5, depth)) * (0.72 + 0.28 * smoothstep(0., 0.1, depth));
    vec3 body = mix(vec3(0.030, 0.165, 0.150), vec3(0.012, 0.082, 0.105), smoothstep(0.7, 2., depth));
    col = mix(bed, body, 1. - exp(-depth * 2.3));
    col *= mix(mix(vec3(1.), vec3(0.95, 0.62, 0.50), dusk * 0.8), vec3(0.07, 0.13, 0.24), night);

    // Sky in the water, warm and pale near the horizon.
    vec3 R = reflect(-V, N);
    float rise = pow(clamp(R.y, 0., 1.), 0.55);
    vec3 zenith = mix(mix(vec3(0.13, 0.33, 0.62), vec3(0.32, 0.30, 0.46), dusk), vec3(0.012, 0.030, 0.085), night);
    vec3 horizon = mix(mix(vec3(0.60, 0.76, 0.86), vec3(0.98, 0.60, 0.36), dusk), vec3(0.055, 0.105, 0.200), night);
    vec3 sky = mix(horizon, zenith, rise);
    sky = mix(sky, sky * 1.25 + 0.04 * (1. - night), smoothstep(0.52, 0.8, vnoise(R.xz / (R.y + 0.25) * 2.3 + 3.)) * 0.5);
    sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.6, 0.1))), uRain * 0.5);

    float cosine = max(dot(N, V), 0.);
    float fresnel = 0.06 + 0.94 * pow(1. - cosine, 4.2);
    vec4 image = vec4(0.);
    if (uMirrorAmount > 0.) {
      // Three taps along the view stretch the image downwards as moving water does.
      vec2 uv = vMirror.xy / vMirror.w + vec2(slope.x - slope.y, slope.x + slope.y) * vec2(0.22, 0.42);
      float smear = 0.004 + 0.014 * breeze;
      image = 0.5 * texture(uMirror, uv) + 0.25 * texture(uMirror, uv + vec2(0.001, smear))
        + 0.25 * texture(uMirror, uv - vec2(0.001, smear));
      image *= uMirrorAmount;
    }
    vec3 seen = sky * (1. - image.a) + image.rgb;
    // Painted objects read clearly even when looking down into the lake.
    col = mix(col, seen, max(min(fresnel, 0.86), image.a * mix(0.34, 0.5, night)) * (0.35 + 0.65 * smoothstep(0., 0.35, depth)));

    // Sun and moon break into sparks on the rough patches.
    vec3 keen = normalize(vec3(-slope.x * 2.2, 1., -slope.y * 2.2));
    float spark = pow(max(dot(keen, normalize(normalize(uSunDir) + V)), 0.), 420.) * (1. - night) * (1. - uRain);
    float moon = pow(max(dot(keen, normalize(normalize(vec3(-0.46, 0.72, -0.46)) + V)), 0.), 220.) * night;
    col += mix(vec3(1.6, 1.5, 1.25), vec3(1.7, 0.9, 0.45), dusk) * spark + vec3(0.42, 0.58, 0.85) * moon;

    // A thin broken line of foam where the water touches sand.
    float lap = inside - 0.45 - 0.22 * sin(uTime * 2.2 + bend * 5.);
    float foam = (1. - smoothstep(0.03, 0.16, abs(lap))) * smoothstep(0.42, 0.7, vnoise(p * 2.7));
    col = mix(col, mix(vec3(0.86, 0.92, 0.88), vec3(0.10, 0.17, 0.27), night), foam * 0.55);

    // Broken green pools directly under the three overhanging canopies.
    for (int i = 0; i < ${waterWillows.length}; i++) {
      vec2 d = (vLocal - uTrees[i].xy) / uTrees[i].z;
      float shade = 1. - smoothstep(0.8, 7.5, length(d) + ripple);
      col = mix(col, col * vec3(0.55, 0.80, 0.58), shade);
    }
  }
  if (ice > 0.) {
    BrookIce sheet = brookIce(p, shore, brookIceMacro(p), brookIceFine(p), 0., up, V);
    col = mix(col, sheet.color, ice);
  }
  // Shallow contact shadows around the pavilion and pier.
  vec2 hall = vLocal - vec2(${HALL.u}, ${HALL.v});
  vec2 pier = vLocal - vec2(${PIER.u}, ${PIER.end});
  float shade = 1. - smoothstep(6., 10., length(hall));
  shade += 1. - smoothstep(0., 1.9, max(abs(pier.x) - 3., abs(pier.y + 5.) - 5.));
  col *= 1. - 0.33 * min(1., shade);
  // Stretch each broken gold reflection toward the viewer.
  if (uNight > 0.12) {
    vec2 dir = vec2(V.x - V.z, V.x + V.z) * 0.707107 / max(length(V.xz), 0.001);
    float glow = 0.;
    for (int i = 0; i < ${lamps.length}; i++) {
      vec2 d = vLocal - uLamps[i];
      float along = dot(d, dir);
      float across = dot(d, vec2(-dir.y, dir.x)) + (slope.x - slope.y) * 6.;
      glow += exp(-dot(d,d) * 0.1) * 0.1
        + exp(-across * across * 1.4 - abs(along - 2.) * 0.52) * (0.06 + ripple * 0.66);
    }
    col += vec3(1., 0.50, 0.105) * glow * smoothstep(0.12, 0.85, uNight);
  }
  float haze = away * 0.00135;
  return vec4(mix(col, uAtmoColor, 1. - exp(-haze * haze)), 1.);
}

void main() {
  fragColor = uSwarm ? glowPoint() : water();
  ${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

interface MirrorImage {
  readonly texture: Texture;
  readonly matrix: Matrix4;
}

export function marshMaterial(ctx: RegionStageContext, swarm: boolean, mirror?: MirrorImage) {
  const uSunDir = { value: new Vector3(0, 1, 0) };
  const uRain = { value: 0 };
  const uTime = { value: 0 };
  const uMirrorAmount = { value: 0 };
  const lights = lamps.map(({ u, v }) => new Vector2(u, v));
  const trees = waterWillows.map(([u, v, scale]) => new Vector3(u, v, scale));
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: swarm,
    depthWrite: !swarm,
    blending: swarm ? AdditiveBlending : NoBlending,
    uniforms: {
      ...ctx.uniforms, uTime, uSunDir, uRain, uMirrorAmount,
      uMirror: { value: mirror?.texture ?? null }, uMirrorMatrix: { value: mirror?.matrix ?? new Matrix4() },
      uSwarm: { value: swarm }, uLamps: { value: lights }, uTrees: { value: trees },
    },
    vertexShader,
    fragmentShader,
  });
  return {
    material,
    uMirrorAmount,
    update(frame: RegionFrame) {
      uSunDir.value.copy(frame.sunDir);
      uRain.value = frame.rain;
      if (!ctx.isReducedMotion()) uTime.value += frame.dt * (swarm ? 1 : 0.32);
    },
  };
}

export function createLake(ctx: RegionStageContext) {
  const mirror = createLakeMirror(ctx);
  const { material, uMirrorAmount, update } = marshMaterial(ctx, false, mirror);
  const mesh = new Mesh(lakeGeometry(), material);
  mesh.onBeforeRender = (renderer, _scene, camera) => mirror.render(renderer, camera);
  return {
    mesh,
    update(frame: RegionFrame) {
      update(frame);
      uMirrorAmount.value = mirror.update(frame);
    },
    dispose: mirror.dispose,
  };
}
