import { AdditiveBlending, BufferAttribute, BufferGeometry, GLSL3, Mesh, NoBlending, ShaderMaterial, Vector2, Vector3 } from "three";
import { BROOK_SHARED_GLSL, GLSL3_TONEMAP_AND_COLORSPACE } from "../../meadow-shaders.js";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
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
out vec3 vWorld, vColor;
out vec2 vLocal;
out float vShore, vLight;

void main() {
  vShore = aValue;
  vLocal = position.xz;
  vWorld = (modelMatrix * vec4(position, 1.)).xyz;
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
in vec3 vWorld, vColor;
in vec2 vLocal;
in float vShore, vLight;
uniform bool uSwarm;
uniform float uTime, uNight, uRain, uSnow;
uniform vec3 uSunDir, uAtmoColor;
uniform vec3 uTrees[${waterWillows.length}];
uniform vec2 uLamps[${lamps.length}];
out vec4 fragColor;
${BROOK_SHARED_GLSL}

vec4 glowPoint() {
  vec2 d = gl_PointCoord * 2. - 1.;
  float r = dot(d, d);
  float core = 1. - smoothstep(0.005, 0.05, r);
  float halo = exp(-5.5 * r);
  return vec4(vColor + 0.36 * core, vLight * (core + 0.5 * halo));
}

vec4 water() {
  vec2 p = vWorld.xz;
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 up = vec3(0., 1., 0.);
  float shore = vShore * vShore;
  float ice = smoothstep(0.05, 0.9, uSnow);
  vec3 col = vec3(0.);
  float ripple = 0.;
  if (ice < 1.) {
    BrookLiquid lake = brookLiquid(p, p.y * 0.62, shore, brookPebble(p), up, V, uSunDir, 0., 0., 0.);
    col = lake.color;
    ripple = lake.broken * 0.68 + lake.crest;
    // Broken green pools directly under the three overhanging canopies.
    for (int i = 0; i < ${waterWillows.length}; i++) {
      vec2 d = (vLocal - uTrees[i].xy) / uTrees[i].z;
      float shade = 1. - smoothstep(0.8, 7.5, length(d) + ripple);
      col = mix(col, col * vec3(0.42, 0.75, 0.49), shade);
    }
  }
  if (ice > 0.) {
    BrookIce sheet = brookIce(p, shore, brookIceMacro(p), brookIceFine(p), 0., up, V);
    col = mix(col, sheet.color, ice);
  }
  // Shallow contact shadows around the pavilion, pier and moored skiff.
  vec2 hall = vLocal - vec2(${HALL.u}, ${HALL.v});
  vec2 pier = vLocal - vec2(${PIER.u}, ${PIER.end});
  vec2 boat = (pier - vec2(0., 1.86)) / vec2(4.2, 1.56);
  float shade = 1. - smoothstep(6., 10., length(hall));
  shade += 1. - smoothstep(0., 1.9, max(abs(pier.x) - 3., abs(pier.y + 5.) - 5.));
  shade += 1. - smoothstep(0.64, 1.4, length(boat));
  col *= 1. - 0.33 * min(1., shade);
  // Stretch each broken gold reflection toward the viewer.
  if (uNight > 0.12) {
    vec2 dir = vec2(V.x - V.z, V.x + V.z) * 0.707107 / max(length(V.xz), 0.001);
    float glow = 0.;
    for (int i = 0; i < ${lamps.length}; i++) {
      vec2 d = vLocal - uLamps[i];
      float along = dot(d, dir);
      float across = dot(d, vec2(-dir.y, dir.x));
      glow += exp(-dot(d,d) * 0.1) * 0.18
        + exp(-across * across * 1.4 - abs(along - 2.) * 0.52) * (0.13 + ripple);
    }
    col += vec3(1., 0.50, 0.105) * glow * smoothstep(0.12, 0.85, uNight);
  }
  float haze = distance(cameraPosition, vWorld) * 0.00135;
  return vec4(mix(col, uAtmoColor, 1. - exp(-haze * haze)), 1.);
}

void main() {
  fragColor = uSwarm ? glowPoint() : water();
  ${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export function marshMaterial(ctx: RegionStageContext, swarm: boolean) {
  const uSunDir = { value: new Vector3(0, 1, 0) };
  const uRain = { value: 0 };
  const uTime = { value: 0 };
  const lights = lamps.map(({ u, v }) => new Vector2(u, v));
  const trees = waterWillows.map(([u, v, scale]) => new Vector3(u, v, scale));
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: swarm,
    depthWrite: !swarm,
    blending: swarm ? AdditiveBlending : NoBlending,
    uniforms: {
      ...ctx.uniforms, uTime, uSunDir, uRain,
      uSwarm: { value: swarm }, uLamps: { value: lights }, uTrees: { value: trees },
    },
    vertexShader,
    fragmentShader,
  });
  return {
    material,
    update(frame: RegionFrame) {
      uSunDir.value.copy(frame.sunDir);
      uRain.value = frame.rain;
      if (!ctx.isReducedMotion()) uTime.value += frame.dt * (swarm ? 1 : 0.32);
    },
  };
}

export function createLake(ctx: RegionStageContext) {
  const { material, update } = marshMaterial(ctx, false);
  return { mesh: new Mesh(lakeGeometry(), material), update };
}
