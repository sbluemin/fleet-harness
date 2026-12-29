import { DoubleSide, MeshStandardMaterial, RepeatWrapping, TextureLoader, type Texture } from "three";
import { applyStorybookAtlas } from "../../storybook.js";
import type { RegionStageContext } from "../region-contract.js";
import { worldAssets } from "../../../world-assets.js";

const urls = worldAssets("regions/forest/surfaces/");

function tile(name: string): Texture {
  const url = urls[`${name}.webp`];
  if (!url) throw new Error(`Missing forest texture: ${name}`);
  const texture = new TextureLoader().load(url);
  texture.flipY = false;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/**
 * 모델은 바탕색과 틈의 그늘만 정점 색에 담고, 잔결은 여기서 얹는다.
 * 초록이 우세한 정점은 이끼, 파랑이 우세한 정점은 밤에 빛나는 새김으로 읽는다.
 */
const KEYS = /* glsl */ `
  float forestPeak = max(0.02, max(vColor.r, max(vColor.g, vColor.b)));
  float forestMoss = smoothstep(0.10, 0.30, (vColor.g - max(vColor.r, vColor.b)) / forestPeak);
  float forestRune = smoothstep(0.20, 0.45, (vColor.b - max(vColor.r, vColor.g)) / forestPeak);
  vec3 forestN = inverseTransformDirection(normalize(vNormal), viewMatrix);
  vec3 forestW = pow(abs(forestN), vec3(5.0));
  forestW /= forestW.x + forestW.y + forestW.z;
  vec3 forestP = vRoofWorldPos;
`;

const STONE_COLOR = /* glsl */ `
  vec3 forestGrain = texture2D(uTile, forestP.zy * 0.42).rgb * forestW.x
    + texture2D(uTile, forestP.xz * 0.42).rgb * forestW.y
    + texture2D(uTile, forestP.xy * 0.42).rgb * forestW.z;
  vec3 forestFace = mix(vColor.rgb, vec3(0.115, 0.10, 0.082), forestRune) * forestGrain * vec3(2.0, 1.90, 1.68);
`;

const BARK_COLOR = /* glsl */ `
  vec3 forestFace = vColor.rgb * texture2D(map, vMapUv).rgb * vec3(0.74, 0.40, 0.22);
`;

const MOSS_COLOR = /* glsl */ `
  vec3 forestFuzz = texture2D(uMoss, forestW.y > 0.5 ? forestP.xz * 0.8 : (forestW.x > forestW.z ? forestP.zy : forestP.xy) * 0.8).rgb;
  // 돌과 이끼가 섞이는 정점의 밝은 중간색은 버리고 그늘만 읽는다.
  float forestShade = clamp(vColor.g * 2.5, 0.35, 1.2);
  diffuseColor.rgb = mix(forestFace, vec3(0.135, 0.235, 0.05) * forestShade * forestFuzz * 2.3, forestMoss);
`;

const STONE_NORMAL = /* glsl */ `
  {
    vec2 tx = texture2D(uTileNormal, forestP.zy * 0.42).xy * 2.0 - 1.0;
    vec2 ty = texture2D(uTileNormal, forestP.xz * 0.42).xy * 2.0 - 1.0;
    vec2 tz = texture2D(uTileNormal, forestP.xy * 0.42).xy * 2.0 - 1.0;
    vec3 bumped = normalize(forestN + (forestW.x * vec3(0.0, -tx.y, tx.x)
      + forestW.y * vec3(ty.x, 0.0, -ty.y) + forestW.z * vec3(tz.x, -tz.y, 0.0)) * mix(0.8, 0.35, forestMoss));
    normal = normalize((viewMatrix * vec4(bumped, 0.0)).xyz);
  }
`;

// 이끼가 덮은 곳은 껍질 골이 덜 드러난다.
const BARK_NORMAL = /* glsl */ `
  {
    vec3 mapN = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
    mapN.xy *= normalScale * mix(1.0, 0.3, forestMoss);
    normal = normalize(tbn * mapN);
  }
`;

const EMISSION = {
  stone: /* glsl */ `
    totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.86, 0.76) * mix(0.10, 0.04, uNight);
    totalEmissiveRadiance += vec3(0.16, 0.78, 0.66) * forestRune * (0.03 + 1.05 * uNight);`,
  bark: /* glsl */ `
    totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.86, 0.76) * mix(0.08, 0.02, uNight);`,
  leaf: /* glsl */ `
    totalEmissiveRadiance += diffuseColor.rgb * vec3(1.12, 1.0, 0.77) * mix(0.16, 0.03, uNight);`,
  glow: /* glsl */ `
    totalEmissiveRadiance += vColor.rgb * mix(vec3(0.10), vec3(1.30, 0.94, 0.46), uNight);`,
} as const;

export type ForestSurface = keyof typeof EMISSION;

export function createForestMaterial(ctx: RegionStageContext, surface: ForestSurface): MeshStandardMaterial {
  const textured = surface === "stone" || surface === "bark";
  const material = new MeshStandardMaterial({ name: `forest-${surface}`, vertexColors: true, roughness: textured ? 0.9 : 0.72 });
  const textures: Texture[] = [];
  const load = (name: string): Texture => {
    const texture = tile(name);
    textures.push(texture);
    return texture;
  };
  const uniforms: Record<string, { value: Texture }> = {};
  if (textured) uniforms.uMoss = { value: load("moss-color") };
  if (surface === "stone") {
    uniforms.uTile = { value: load("stone-color") };
    uniforms.uTileNormal = { value: load("stone-normal") };
  } else if (surface === "bark") {
    material.map = load("bark-color");
    material.normalMap = load("bark-normal");
    // glTF의 UV는 그림 위쪽에서 시작한다.
    material.normalScale.set(0.9, -0.9);
  } else if (surface === "leaf") {
    material.side = DoubleSide;
    applyStorybookAtlas(material);
  }
  // 눈과 밤 유니폼, 월드 좌표는 공유 지붕 셰이더의 것을 그대로 쓴다.
  const source = ctx.materials.roof;
  material.customProgramCacheKey = () => `the-world-forest-${surface}-v1`;
  material.onBeforeCompile = (shader, renderer) => {
    if (textured) {
      const color = KEYS + (surface === "stone" ? STONE_COLOR : BARK_COLOR) + MOSS_COLOR;
      // 눈은 이 색 위에 쌓여야 하므로 공유 셰이더보다 먼저 끼운다.
      shader.fragmentShader = Object.keys(uniforms).map((name) => `uniform sampler2D ${name};\n`).join("")
        + shader.fragmentShader
          .replace("#include <map_fragment>", "")
          .replace("#include <color_fragment>", `${color}\n#include <color_fragment>`);
      Object.assign(shader.uniforms, uniforms);
    }
    source.onBeforeCompile(shader, renderer);
    if (textured) shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", "");
    if (textured) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <normal_fragment_maps>", surface === "stone" ? STONE_NORMAL : BARK_NORMAL);
    } else if (surface === "leaf") {
      // 잎은 뒷면도 덤불 바깥을 향한 노멀로 비춰야 검게 뒤집히지 않는다.
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <normal_fragment_begin>", "#include <normal_fragment_begin>\n  normal = normalize(vNormal);");
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${EMISSION[surface]}`);
  };
  material.addEventListener("dispose", () => {
    for (const texture of textures) texture.dispose();
  });
  return material;
}
