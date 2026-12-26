import { Color, InstancedMesh, LatheGeometry, Object3D, Vector2 } from "three";
import type { RegionStageContext } from "../region-contract.js";
import type { Mushroom } from "./springs-layout.js";

// Radius in cap widths, height in stem-to-tip units. The skirt flares out
// below the gills, and the cap rolls under at the brim.
const PROFILE = [
  [0.25, -0.10], [0.30, 0.04], [0.255, 0.16], [0.15, 0.43],
  [0.28, 0.395], [0.17, 0.49], [0.18, 0.64],
  [0.66, 0.575], [0.92, 0.565], [1, 0.62],
  [0.94, 0.72], [0.75, 0.85], [0.50, 0.95], [0.26, 0.99], [0, 1],
] as const;

function mushroomMaterial(ctx: RegionStageContext, detail?: { value: number }) {
  const mat = ctx.materials.accent.clone();
  mat.userData = {};
  mat.customProgramCacheKey = () => "springs-mushroom-v1";
  mat.onBeforeCompile = shader => {
    shader.uniforms["uNight"] = ctx.uniforms.uNight;
    shader.uniforms["uSnow"] = ctx.uniforms.uSnow;
    shader.uniforms["uDetail"] = detail ?? { value: 1 };
    shader.vertexShader = "varying vec2 vProfile;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       vProfile = uv * vec2(1., ${PROFILE.length - 1}.);
      `,
    );
    shader.fragmentShader = `varying vec2 vProfile;
      uniform float uNight;
      uniform float uSnow;
      uniform float uDetail;
    ` + shader.fragmentShader.replace("#include <color_fragment>", /* glsl */ `
      #include <color_fragment>
      vec3 cap = diffuseColor.rgb;
      float row = vProfile.y;
      float angle = vProfile.x * 6.2831853;
      float rib = 0.5 + 0.5 * cos(angle * 36.);
      vec3 milk = mix(vec3(1., .61, .36), vec3(1., .92, .72), smoothstep(0., 3., row));
      float gills = smoothstep(5.6, 6.2, row) * (1. - smoothstep(8., 8.5, row));
      milk *= 0.88 + 0.12 * cos(12. * angle + row * .8);
      milk = mix(milk, vec3(1., .75, .47) * (.72 + .28 * rib), gills);
      float brim = smoothstep(8.2, 8.55 + .12 * sin(12. * angle), row);
      // Stagger pearl spots in three rings along the curved surface.
      float band = clamp(floor((row - 8.55) / 1.55), 0., 2.);
      float n = 13. - band * 4.;
      float u = vProfile.x * n + .5 * band;
      float v = (row - 9.32 - band * 1.55) * .63 + .07 * sin(angle * 5.);
      float size = .21 + .069 * cos(3. * angle + band * 4.);
      float dist = length(vec2(fract(u) - .5, v)) - size;
      float aa = max(.012, fwidth(dist));
      float spots = (1. - smoothstep(-aa, aa, dist)) * uDetail;
      float frost = smoothstep(10.5, 12.8, row + .35 * sin(angle * 7.)) * uSnow;
      vec3 shaded = cap * (.78 + .32 * smoothstep(8.5, 12., row) + .055 * cos(angle * 9.));
      vec3 paint = mix(cap, shaded, uDetail);
      paint = mix(paint, vec3(1., .94, .74), spots);
      paint = mix(paint, vec3(.88, .95, 1.), frost);
      diffuseColor.rgb = mix(milk, paint, brim);
      totalEmissiveRadiance += uNight * (
        gills * (.18 + .24 * rib) * mix(cap, vec3(1., .69, .36), .52)
        + brim * (paint * .16 + spots * vec3(.54, .36, .17)) * (1. - frost)
      );
    `);
  };
  return mat;
}

export function mushrooms(
  ctx: RegionStageContext,
  plants: readonly Mushroom[],
  segments: number,
  part?: "cap" | "stem",
  detail?: { value: number },
): InstancedMesh {
  const profile = part === "stem" ? PROFILE.slice(0, 7) : part === "cap" ? PROFILE.slice(6) : PROFILE;
  const shape = new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), segments);
  const pos = shape.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const a = shape.getAttribute("uv").getX(i) * 2 * Math.PI;
    const y = pos.getY(i);
    const bend = Math.max(0, y);
    pos.setXYZ(i, pos.getX(i) + bend * 0.18, y + (0.013 * Math.sin(3 * a) * Math.hypot(pos.getX(i), pos.getZ(i)) + 0.034 * pos.getX(i)) * bend, pos.getZ(i));
  }
  shape.computeVertexNormals();
  const mesh = new InstancedMesh(shape, part ? ctx.materials.accent : mushroomMaterial(ctx, detail), plants.length);
  const pose = new Object3D();
  const tint = new Color();
  plants.forEach(({ x, z, h, width, color }, i) => {
    pose.position.set(x, ctx.groundHeight(x, z), z);
    pose.rotation.y = x * 2 + z;
    pose.scale.set(width * h, h, width * h);
    pose.updateMatrix();
    mesh.setMatrixAt(i, pose.matrix);
    mesh.setColorAt(i, tint.setHex(part === "stem" ? 0xffecc7 : color));
  });
  mesh.castShadow = !part;
  mesh.receiveShadow = true;
  return mesh;
}
