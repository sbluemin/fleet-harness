import { MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader, type WebGLProgramParametersWithUniforms } from "three";

const urls = import.meta.glob<string>("./surfaces/*.webp", {
  eager: true, query: "?url", import: "default",
});

export const NAVAL_TILE_METRES = {
  limestone: 4, paving: 4, steel: 4, copper: 4, oak: 2, brass: 2, glass: 2, trim: 4, road: 4,
} as const;
export type NavalSurface = keyof typeof NAVAL_TILE_METRES;
export type NavalMaterials = Readonly<Record<NavalSurface, MeshStandardMaterial>>;

// Multipliers for the blue channel of each ORM. Oxidation and marine paint
// leave little bare metal under the meadow's low-intensity environment light.
const metalness: Record<NavalSurface, number> = {
  limestone: 0, paving: 0, steel: 0.14, copper: 0.18, oak: 0, brass: 0.68, glass: 0, trim: 0.55, road: 0,
};

type Weathering = "stone" | "steel";

/** Breaks up the 4 m repeat without another texture read. The blue channel of these ORMs
 * carries one value per slab or plate instead of metalness, so each repeat shades its
 * stones differently. Red is AO, below 0.77 only inside the joints.
 * A subclass keeps the shader through clone(). A consumer that sets its own
 * onBeforeCompile replaces this and gets the plain maps. */
class WeatheredMaterial extends MeshStandardMaterial {
  weather(kind: Weathering): this {
    this.defines = { ...this.defines, [kind === "stone" ? "NAVAL_STONE" : "NAVAL_STEEL"]: "" };
    return this;
  }

  override copy(source: MeshStandardMaterial): this {
    super.copy(source);
    this.defines = { ...source.defines };
    return this;
  }

  override onBeforeCompile(shader: WebGLProgramParametersWithUniforms): void {
    shader.vertexShader = `varying vec3 vNaval;\n${shader.vertexShader}`.replace(
      "#include <project_vertex>", /* glsl */ `#include <project_vertex>
      #ifdef NAVAL_STEEL
        // Moving machinery must not slide through the pattern. Quantized meshes keep metre units.
        vNaval = position * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
      #else
        vec4 navalAt = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          navalAt = instanceMatrix * navalAt;
        #endif
        vNaval = (modelMatrix * navalAt).xyz;
      #endif`,
    );
    shader.fragmentShader = `varying vec3 vNaval;
      float navalHash(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.zyx + 31.32);
        return fract((p.x + p.y) * p.z);
      }
      float navalNoise(vec3 p) {
        vec3 c = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        vec2 e = vec2(0.0, 1.0);
        vec4 a = vec4(navalHash(c), navalHash(c + e.yxx), navalHash(c + e.xyx), navalHash(c + e.yyx));
        vec4 b = vec4(navalHash(c + e.xxy), navalHash(c + e.yxy), navalHash(c + e.xyy), navalHash(c + e.yyy));
        vec4 v = mix(a, b, f.z);
        vec2 r = mix(v.xz, v.yw, f.x);
        return mix(r.x, r.y, f.y);
      }
      ${shader.fragmentShader}`.replace("#include <metalnessmap_fragment>", /* glsl */ `#include <metalnessmap_fragment>
      #if defined(USE_METALNESSMAP) && defined(USE_ROUGHNESSMAP)
      {
        float up = abs(dot(normalize(vNormal), viewMatrix[1].xyz));
        float slab = texelMetalness.b;
        #ifdef NAVAL_STONE
          float joint = 1.0 - smoothstep(0.70, 0.86, texelRoughness.r);
          float broad = navalNoise(vNaval * 0.13);
          float patchy = navalNoise(vNaval * 0.47 + 9.0);
          float drift = 6.2832 * (slab * 3.0 + broad * 1.3);
          vec3 stone = diffuseColor.rgb * (1.0 + 0.15 * sin(drift));
          stone *= mix(vec3(1.07, 1.0, 0.90), vec3(0.94, 1.0, 1.06), 0.5 + 0.5 * sin(drift * 1.7 + 2.0));
          float stain = smoothstep(0.48, 0.82, patchy * 0.6 + broad * 0.4);
          stone *= mix(vec3(1.06), vec3(0.80, 0.78, 0.72), stain);
          float damp = smoothstep(0.52, 0.74, broad) * smoothstep(0.3, 0.7, patchy);
          vec3 soil = mix(diffuseColor.rgb * mix(1.18, 0.82, patchy), vec3(0.17, 0.235, 0.08), damp * (0.12 + 0.6 * up));
          diffuseColor.rgb = mix(stone, soil, joint);
          roughnessFactor = clamp(roughnessFactor + 0.08 - 0.22 * (1.0 - stain) * (1.0 - joint) * up, 0.3, 1.0);
        #endif
        #ifdef NAVAL_STEEL
          metalnessFactor = metalness * 0.55;
          float area = navalNoise(vNaval * 0.09 + 3.0);
          float fade = navalNoise(vNaval * vec3(1.3, 0.28, 1.3));
          // Parts painted by vertex color drop the map and keep their own hue.
          #ifdef USE_MAP
            diffuseColor.rgb *= mix(vec3(0.76, 0.84, 0.94), vec3(1.30, 1.24, 1.10), smoothstep(0.25, 0.75, area));
          #endif
          diffuseColor.rgb *= 1.0 + 0.10 * sin(6.2832 * (slab * 2.0 + area * 2.0)) + 0.22 * (fade - 0.5);
          // Salt and sun lift the tops of rails, plinths and tank roofs off their sides.
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.35 + 0.035, smoothstep(0.45, 0.95, up) * 0.75);
          roughnessFactor = clamp(roughnessFactor + 0.24 * (fade - 0.5), 0.25, 1.0);
        #endif
      }
      #endif`);
  }
}

function loadMaterials(): NavalMaterials {
  const loader = new TextureLoader();
  function surface(name: NavalSurface): MeshStandardMaterial {
    function map(channel: "color" | "normal" | "orm") {
      const url = urls[`./surfaces/${name}-${channel}.webp`];
      if (!url) throw new Error(`Missing naval texture: ${name}-${channel}`);
      const texture = loader.load(url);
      texture.flipY = false;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.anisotropy = 4;
      if (channel === "color") texture.colorSpace = SRGBColorSpace;
      return texture;
    }
    const orm = map("orm");
    const material = new WeatheredMaterial({
      name, map: map("color"), normalMap: map("normal"),
      aoMap: orm, roughnessMap: orm, metalnessMap: orm, metalness: metalness[name], roughness: 1,
    });
    if (name === "limestone") material.color.setRGB(1.075, 1.055, 1.065);
    if (name === "limestone" || name === "paving" || name === "road") material.weather("stone");
    if (name === "steel") material.weather("steel");
    // glTF UVs start at the top of the image.
    material.normalScale.y = -1;
    return material;
  }
  return {
    limestone: surface("limestone"), paving: surface("paving"), steel: surface("steel"),
    copper: surface("copper"), brass: surface("brass"), glass: surface("glass"),
    oak: surface("oak"), trim: surface("trim"), road: surface("road"),
  };
}

let shared: NavalMaterials | undefined;
let users = 0;

/** Acquire inside the enabled stage. The maps supply the full base color.
 * Keep vertexColors off for painted GLBs. Enable on a clone only for white-based shading. */
export function acquireNavalMaterials() {
  const materials = shared ??= loadMaterials();
  users++;
  let released = false;
  return {
    materials,
    release() {
      if (released) return;
      released = true;
      if (--users > 0) return;
      for (const material of Object.values(materials)) {
        material.map?.dispose();
        material.normalMap?.dispose();
        material.aoMap?.dispose();
        material.dispose();
      }
      shared = undefined;
    },
  };
}
