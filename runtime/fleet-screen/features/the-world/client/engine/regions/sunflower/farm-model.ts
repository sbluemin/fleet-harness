import {
  Color, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Vector3, Vector4,
  type BufferGeometry, type Material,
} from "three";
import { applyStorybookAtlas } from "../../storybook.js";
import { mountLandmarkModel, paintedLandmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";

export type FarmPart = "Barn" | "Mill" | "Silo" | "Sails" | "Bale" | "Fence" | "FencePost" | "Lamp" | "Cart"
  | "Scarecrow" | "Verge" | "Sunflower" | "SunflowerMid" | "SunflowerFar";

const NOISE = /* glsl */ `
  float farmHash(vec2 p) {
    p = fract(p * vec2(0.1231, 0.3171));
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x);
  }
  float farmNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(farmHash(i), farmHash(i + vec2(1.0, 0.0)), f.x),
      mix(farmHash(i + vec2(0.0, 1.0)), farmHash(i + vec2(1.0)), f.x), f.y);
  }
`;

// The barn, mill and lamp use the atlas in [0, 1]. Other surfaces keep negative
// glTF V for metre-based grain, with each 100 m band selecting a surface.
const paint = new WeakMap<RegionStageContext, MeshStandardMaterial>();

export function farmPaint(ctx: RegionStageContext): MeshStandardMaterial {
  const cached = paint.get(ctx);
  if (cached) return cached;
  const m = paintedLandmark(ctx);
  const base = m.onBeforeCompile.bind(m);
  applyStorybookAtlas(m);
  m.customProgramCacheKey = () => "the-world-farm-paint-v5";
  m.onBeforeCompile = (shader, renderer) => {
    base(shader, renderer);
    shader.fragmentShader = `${NOISE}\n${shader.fragmentShader}`.replace(
      "#include <map_fragment>", /* glsl */ `
      if (vMapUv.y >= 0.0) {
        #include <map_fragment>
      } else {
        vec2 vGrain = vec2(vMapUv.x, 1.0 - vMapUv.y);
        float kind = floor(vGrain.y / 100.0);
        vec2 g = vec2(vGrain.x, mod(vGrain.y, 100.0));
        float metre = max(length(dFdx(g)), length(dFdy(g)));
        float near = 1.0 - smoothstep(0.018, 0.075, metre);
        float tone = 0.0;
        if (kind < 0.5) {
          tone = (farmNoise(vec2(g.x * 0.6, g.y * 3.1)) - 0.5) * 0.16;
          if (near > 0.0) tone += (farmNoise(vec2(g.x * 1.7, g.y * 24.0)) * 0.62 + farmNoise(vec2(g.x * 6.0, g.y * 71.0)) * 0.38 - 0.5) * 0.46 * near;
        } else if (kind < 1.5) {
          tone = (farmNoise(g * 0.8) - 0.5) * 0.13;
          if (near > 0.0) tone += (farmNoise(g * 4.3) * 0.55 + farmNoise(g * 17.0) * 0.45 - 0.5) * 0.3 * near;
        } else if (kind > 3.5) {
          tone = (farmNoise(g * 2.3) * 0.4 + farmNoise(g * 8.0) * 0.34 + farmNoise(g * 27.0) * 0.26 - 0.5) * mix(0.5, 1.25, near);
        } else if (kind > 2.5 && near > 0.0) {
          tone = (farmNoise(vec2(g.x * 7.0, g.y * 46.0)) * 0.6 + farmNoise(vec2(g.x * 31.0, g.y * 13.0)) * 0.4 - 0.5) * 0.74 * near;
        }
        diffuseColor.rgb *= 1.0 + tone;
      }`,
    ).replace(
      "#include <roughnessmap_fragment>", /* glsl */ `
      #include <roughnessmap_fragment>
      // Burnished metal shares the last tile with a white swatch at the right.
      if (vMapUv.y > 0.75 && vMapUv.x > 0.5 && vMapUv.x < 0.94) roughnessFactor = 0.48;`,
    ).replace(
      "#include <emissivemap_fragment>", /* glsl */ `
      #include <emissivemap_fragment>
      // Lamplight and lit windows keep the yard warm after dark.
      totalEmissiveRadiance += diffuseColor.rgb * vec3(0.2, 0.15, 0.13) * uNight;`,
    );
  };
  paint.set(ctx, m);
  return m;
}

function add(
  root: Group, geometry: BufferGeometry, material: Material, placements: readonly Matrix4[] | undefined, shadow: boolean,
): void {
  let mesh: Mesh;
  if (placements) {
    const batch = new InstancedMesh(geometry, material, placements.length);
    placements.forEach((matrix, i) => batch.setMatrixAt(i, matrix));
    batch.computeBoundingSphere();
    mesh = batch;
  } else mesh = new Mesh(geometry, material);
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  root.add(mesh);
}

/** Thin blades take the light of the ground they grow from, like the meadow grass. */
function liftNormals(geometry: BufferGeometry): void {
  const normal = geometry.getAttribute("normal");
  const uv = geometry.getAttribute("uv");
  const n = new Vector3();
  for (let i = 0; i < normal.count; i++) {
    // Verge shares a draw call with the pebbles. Only the plant band needs lifted normals.
    if (Math.floor((1 - uv.getY(i)) / 100) !== 2) continue;
    n.fromBufferAttribute(normal, i).multiplyScalar(0.3);
    n.y = Math.abs(n.y) + 0.8;
    n.normalize();
    normal.setXYZ(i, n.x, n.y, n.z);
  }
}

/** Mounts one painted model and its lit panes, once or at every placement. */
export function farmPart(
  ctx: RegionStageContext, name: FarmPart, far = false,
  { placements, shadow = !far, glass = ctx.materials.window }:
  { placements?: readonly Matrix4[]; shadow?: boolean; glass?: Material } = {},
): Group {
  const root = new Group();
  root.name = `sunflower-${name}`;
  mountLandmarkModel(ctx, root, (model) => {
    const id = far ? `${name}Far` : name;
    const part = model.getObjectByName(id);
    if (!(part instanceof Mesh)) {
      console.warn(`[the-world] Missing farm mesh: ${id}`);
      return;
    }
    if (name === "Verge") liftNormals(part.geometry);
    add(root, part.geometry, farmPaint(ctx), placements, shadow);
    const panes = model.getObjectByName(`${id}Glass`);
    if (panes instanceof Mesh) add(root, panes.geometry, glass, placements, false);
  }, far);
  return root;
}

export interface FlowerView {
  /** Camera in farm coordinates. */
  readonly eye: { value: Vector4 };
  /** Admiral in farm coordinates. w is 0 while nobody needs an open view. */
  readonly admiral: { value: Vector4 };
  /** Centre and radius of the closest models. */
  readonly close: { value: Vector4 };
}

export function flowerView(): FlowerView {
  return { eye: { value: new Vector4() }, admiral: { value: new Vector4() }, close: { value: new Vector4(0, 0, -1, 0) } };
}

// uv.x: 0..1 leaf, 2..3 seed head, 4..5 petal, 6 stem, 7 calyx.
export function flowerPaint(ctx: RegionStageContext, view: FlowerView, wind: { value: number }, yields: boolean): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: new Color(0xffffff), vertexColors: true, side: DoubleSide, roughness: 0.68 });
  const swap = { value: yields ? 1 : 0 };
  m.customProgramCacheKey = () => "the-world-sunflower-v4";
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uBreeze: wind, uNight: ctx.uniforms.uNight, uSnow: ctx.uniforms.uSnow,
      uEye: view.eye, uAdmiral: view.admiral, uClose: view.close, uYields: swap,
    });
    shader.vertexShader = `
      uniform float uBreeze, uNight, uSnow, uYields;
      uniform vec4 uEye, uAdmiral, uClose;
      varying vec2 vPart;
      ${shader.vertexShader}
    `.replace("#include <beginnormal_vertex>", /* glsl */ `
      #include <beginnormal_vertex>
      vec3 foot = instanceMatrix[3].xyz;
      float chance = fract(sin(dot(foot.xz, vec2(12.9898, 78.233))) * 43758.5453);
      float chance2 = fract(chance * 57.31 + foot.x * 0.37);
      // No two heads quite share an angle or a size.
      bool onHead = uv.x > 1.5 && abs(uv.x - 6.0) > 0.5;
      float nod = (chance2 - 0.36) * 0.85;
      float turn = (chance - 0.5) * 1.1;
      mat3 pose = mat3(cos(turn), 0.0, -sin(turn), 0.0, 1.0, 0.0, sin(turn), 0.0, cos(turn))
        * mat3(1.0, 0.0, 0.0, 0.0, cos(nod), sin(nod), 0.0, -sin(nod), cos(nod));
      if (onHead) objectNormal = pose * objectNormal;
    `).replace("#include <begin_vertex>", /* glsl */ `
      #include <begin_vertex>
      vPart = vec2(uv.x, 1.0 - uv.y);
      const vec3 neck = vec3(0.044, 1.64, 0.16);
      if (onHead) transformed = neck + pose * (transformed - neck) * (0.96 + 0.44 * chance);
      float rise = max(0.0, position.y) / 1.6;
      rise *= rise;
      transformed.x += (chance2 - 0.5) * 0.42 * rise;
      transformed.z += (chance - 0.45) * 0.3 * rise;
      float phase = dot(foot.xz, vec2(0.35, 0.17));
      float sway = sin(uBreeze * 1.62 + phase) + 0.33 * sin(uBreeze * 2.3 - phase);
      transformed.x += 0.095 * sway * smoothstep(0.0, 1.6, position.y);
      // Flowers standing in the camera's line to the admiral stay below it.
      vec2 away = uEye.xz - uAdmiral.xz;
      vec2 gap = foot.xz - uAdmiral.xz;
      float along = clamp(dot(gap, away) / max(dot(away, away), 0.01), 0.0, 1.0);
      float lane = uAdmiral.w * (1.0 - smoothstep(1.0, 2.1, length(gap - away * along)));
      float sight = mix(uAdmiral.y + 0.06, uEye.y, along) - foot.y;
      float room = clamp(sight / (2.1 * length(instanceMatrix[1].xyz)), 0.17, 1.0);
      transformed *= mix(1.0, room, lane);
      if (uYields > 0.5 && distance(foot.xz, uClose.xy) < uClose.z) transformed *= 0.0;
      // Sunlight through thin petals and leaves, including the shaded face.
      vColor.rgb *= 1.0 + (1.0 - uNight) * (1.0 - uSnow) * vec3(0.62, 0.57, 0.18);
      float cap = max(smoothstep(1.63, 2.04, position.y), smoothstep(0.55, 0.95, abs(normal.y)));
      vColor.rgb = mix(vColor.rgb, vec3(0.88, 0.94, 1.0), uSnow * (0.1 + 0.85 * cap));
    `);
    shader.fragmentShader = `
      uniform float uNight, uSnow;
      varying vec2 vPart;
      ${shader.fragmentShader}
    `.replace("#include <color_fragment>", /* glsl */ `
      #include <color_fragment>
      {
        float texel = max(length(dFdx(vPart)), length(dFdy(vPart)));
        if (vPart.x < 1.5) {
          float across = abs(vPart.y);
          float veins = abs(fract(vPart.x * 7.0 - across * 1.7) - 0.5) * 2.0;
          float line = max(1.0 - smoothstep(0.02, 0.09, across), 0.62 * smoothstep(0.8, 0.98, veins) * (1.0 - across));
          float fade = 1.0 - smoothstep(0.02, 0.09, texel);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.75, 1.42, 1.5) + vec3(0.02, 0.035, 0.0), line * fade);
          diffuseColor.rgb *= 1.0 - 0.16 * fade * smoothstep(0.35, 0.0, veins);
        } else if (vPart.x < 3.5) {
          // Seeds sit where two families of Fibonacci spirals cross.
          vec2 p = (vPart - vec2(2.5, 0.0)) * 2.0;
          float r = length(p);
          float a = atan(p.y, p.x) / 6.2831853;
          float k = r * r * 250.0;
          vec3 arms = cos(6.2831853 * vec3(13.0 * a + k * 0.03444, 21.0 * a - k * 0.02129, 34.0 * a + k * 0.01316));
          float seeds = mix(arms.x + arms.y, arms.y + arms.z, smoothstep(0.5, 0.64, r)) * 0.5;
          float fade = 1.0 - smoothstep(0.025, 0.09, texel);
          vec3 seed = mix(vec3(0.028, 0.011, 0.008), vec3(0.25, 0.105, 0.03), smoothstep(-0.25, 0.85, seeds));
          float pollen = smoothstep(0.6, 0.76, r) * (1.0 - smoothstep(0.9, 1.0, r));
          seed = mix(seed, vec3(0.86, 0.38, 0.035), pollen * smoothstep(0.1, 0.8, seeds));
          seed = mix(seed, seed * vec3(0.95, 1.6, 0.8) + vec3(0.03, 0.045, 0.005), 1.0 - smoothstep(0.12, 0.34, r));
          diffuseColor.rgb = mix(diffuseColor.rgb, seed, 0.92 * fade);
        } else if (vPart.x < 5.5) {
          float s = vPart.x - 4.0;
          float pleat = cos(vPart.y * 11.0) * (1.0 - s * 0.6);
          diffuseColor.rgb *= mix(vec3(1.2, 1.24, 0.9), vec3(1.0), uSnow);
          diffuseColor.rgb *= 1.0 + 0.12 * pleat * (1.0 - smoothstep(0.05, 0.2, texel));
        }
      }`,
    ).replace("#include <emissivemap_fragment>", /* glsl */ `
      #include <emissivemap_fragment>
      // Pale petals keep a little moonlight.
      float petal = step(3.5, vPart.x) * step(vPart.x, 5.5);
      totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(0.0), vec3(0.12, 0.14, 0.21) + vec3(0.24, 0.21, 0.12) * petal, uNight);
      // Light glows through petals that face away from the sun.
      totalEmissiveRadiance += diffuseColor.rgb * 0.2 * petal * (1.0 - uNight);
    `);
  };
  return m;
}
