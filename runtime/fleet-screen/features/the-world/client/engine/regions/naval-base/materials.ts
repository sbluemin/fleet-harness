import { MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader } from "three";

const urls = import.meta.glob<string>("./surfaces/*.webp", {
  eager: true, query: "?url", import: "default",
});

export const NAVAL_TILE_METRES = {
  limestone: 4, paving: 4, steel: 4, copper: 4, oak: 2, brass: 2, glass: 2, trim: 4,
} as const;
export type NavalSurface = keyof typeof NAVAL_TILE_METRES;
export type NavalMaterials = Readonly<Record<NavalSurface, MeshStandardMaterial>>;

// Multipliers for the blue channel of each ORM. Oxidation and marine paint
// leave little bare metal under the meadow's low-intensity environment light.
const metalness: Record<NavalSurface, number> = {
  limestone: 0, paving: 0, steel: 0.14, copper: 0.18, oak: 0, brass: 0.68, glass: 0, trim: 0.55,
};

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
    const material = new MeshStandardMaterial({
      name, map: map("color"), normalMap: map("normal"),
      aoMap: orm, roughnessMap: orm, metalnessMap: orm, metalness: metalness[name], roughness: 1,
    });
    if (name === "limestone") material.color.setRGB(1.075, 1.055, 1.065);
    // glTF UVs start at the top of the image.
    material.normalScale.y = -1;
    return material;
  }
  return {
    limestone: surface("limestone"), paving: surface("paving"), steel: surface("steel"),
    copper: surface("copper"), brass: surface("brass"), glass: surface("glass"),
    oak: surface("oak"), trim: surface("trim"),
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
