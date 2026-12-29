import {
  BufferAttribute, DoubleSide, SRGBColorSpace, TextureLoader, type BufferGeometry, type Group, type MeshStandardMaterial,
} from "three";
import { createPaintMaterial, type Fx, type PaintKit, type Vec3 } from "../harbor/harbor-paint.js";
import type { RegionStageContext } from "../region-contract.js";
import { REGION_PLACEMENTS } from "../region-layout.js";
import { treeMaterials } from "../region-tree-loader.js";
import { worldAsset } from "../../../world-assets.js";

/** Marks weathered timber in the paint kit. The harbor glow channel is never negative. */
export const TIMBER: Fx = [-1, 0, 0];

/** The three hanging fronds fill the left three quarters of the atlas, root at the top. */
export function leafAtlas() {
  const atlas = new TextureLoader().load(worldAsset("regions/wetland/marsh-leaves.webp"));
  atlas.colorSpace = SRGBColorSpace;
  atlas.flipY = false;
  atlas.anisotropy = 4;
  return atlas;
}

/** One cut-out leaf program for the willows and every marsh plant. */
export function leafMaterials(ctx: RegionStageContext): ReturnType<typeof treeMaterials> {
  const { bark, crown } = treeMaterials(ctx);
  const atlas = leafAtlas();
  const compile = crown.onBeforeCompile;
  const key = crown.customProgramCacheKey();
  crown.map = atlas;
  crown.bumpMap = null;
  crown.alphaTest = 0.4;
  crown.side = DoubleSide;
  crown.addEventListener("dispose", () => atlas.dispose());
  crown.customProgramCacheKey = () => `${key}-marsh-leaves`;
  crown.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    shader.vertexShader = shader.vertexShader.replace("float swayAmp =", `
      // Hanging fronds swing from the branch. Everything else keeps the shared sway.
      float hang = uv.x < 0.75 ? uv.y * uv.y : 0.0;
      float breeze = sin(uWindTime * 0.9 + fwPos.x * 0.21 + fwPos.z * 0.17) + 0.4 * sin(uWindTime * 2.3 + fwPos.z * 0.8 + fwPos.x);
      transformed.xz += hang * breeze * vec2(0.19, 0.12);
      float swayAmp =`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <map_fragment>", `#include <map_fragment>
        // Smaller mips average the gaps away. Recover the lost coverage so far fronds stay full.
        vec2 leafStep = fwidth(vMapUv) * 1024.0;
        diffuseColor.a *= 1.0 + 0.3 * max(0.0, log2(max(leafStep.x, leafStep.y)));`)
      // The normals follow the crown, not the card, so both faces share one shade.
      .replace("#include <normal_fragment_begin>", "#include <normal_fragment_begin>\nnormal = normalize(vNormal);");
  };
  return { bark, crown };
}

/** Plants carry only painted colors. Point them at the white patch of the atlas. */
export function paintedUv(geometry: BufferGeometry): void {
  if (geometry.getAttribute("uv")) return;
  const uv = new Float32Array(geometry.getAttribute("position").count * 2);
  for (let i = 0; i < uv.length; i += 2) {
    uv[i] = 0.7725;
    uv[i + 1] = 0.0225;
  }
  geometry.setAttribute("uv", new BufferAttribute(uv, 2));
}

/** Copy a painted fitting from the landmark file into a paint kit. */
export function stamp(kit: PaintKit, model: Group, name: string, at: Vec3, rot?: Vec3, scale?: Vec3, fx?: Fx): void {
  const part = model.getObjectByName(name) as { geometry?: BufferGeometry } | undefined;
  const source = part?.geometry;
  if (!source) {
    console.warn(`[the-world] Missing marsh fitting: ${name}`);
    return;
  }
  const color = source.getAttribute("color");
  let i = 0;
  kit.geometry(source.clone(), (_p, _n, out) => {
    out.setRGB(color.getX(i), color.getY(i), color.getZ(i));
    i += 1;
  }, at, rot, scale, fx);
}

/** The harbor paint with wood grain, and snow that wears thin where people walk. */
export function deckMaterial(ctx: RegionStageContext): MeshStandardMaterial {
  const material = createPaintMaterial(ctx.uniforms);
  const compile = material.onBeforeCompile;
  const { x, z } = REGION_PLACEMENTS.wetland;
  material.customProgramCacheKey = () => "the-world-marsh-deck";
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replaceAll("vPaintGlow", "max(vPaintGlow, 0.0)")
      .replace("varying float max(vPaintGlow, 0.0);", "varying float vPaintGlow;")
      .replace("float paintSnow =", `
        float timber = max(-vPaintGlow, 0.0);
        float wear = 0.0;
        if (timber > 0.0) {
          vec2 deck = vPaintPos.xz - vec2(${x.toFixed(1)}, ${z.toFixed(1)});
          deck = vec2(deck.x - deck.y, deck.x + deck.y) * 0.707107;
          float lane = floor(deck.x * 2.0 + 0.001);
          wear = 0.62 * sin(deck.y * 0.63 + lane * 2.3) + 0.38 * sin(deck.y * 1.7 + lane * 4.1);
          float ring = deck.x * 34.0 + wear * 2.6 + 0.35 * sin(deck.y * 5.0 + lane);
          float seen = 1.0 - smoothstep(0.35, 1.5, fwidth(ring));
          float vein = pow(0.5 + 0.5 * sin(ring), 3.0) + 0.45 * pow(0.5 + 0.5 * sin(ring * 2.7 + lane), 5.0);
          diffuseColor.rgb *= 1.0 + (0.1 - 0.3 * vein) * seen + 0.09 * wear;
        }
        float paintSnow =`)
      .replace("paintSnow * 0.84", "paintSnow * mix(0.84, mix(0.2, 0.66, smoothstep(-0.5, 0.6, wear + brush * 0.5)), timber)");
  };
  return material;
}
