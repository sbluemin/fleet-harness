import { LOD, Mesh, MeshBasicMaterial, MeshStandardMaterial, Vector3, type Camera } from "three";
import { loadNavalModel } from "./load-model.js";
import { NAVAL_BASE_LAYOUT } from "./layout.js";
import { headquartersBounds } from "./headquarters-bounds.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "./materials.js";
import type { NavalBaseStructure } from "./structures.js";

const files = import.meta.glob<string>("./admiralty*.glb.gz", {
  eager: true, query: "?url", import: "default",
});

const MID = 165;
const FAR = 310;

// The low-cost silhouette stays visible while the detailed front loads.
class Admiralty extends LOD {
  private readonly eye = new Vector3();

  constructor(private readonly request: (distance: number) => void) {
    super();
    this.name = "naval-headquarters";
    const { x, z } = NAVAL_BASE_LAYOUT.headquarters;
    this.position.set(x, NAVAL_BASE_LAYOUT.plazaY, z);
  }

  override update(camera: Camera): void {
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const zoom = "zoom" in camera && typeof camera.zoom === "number" ? camera.zoom : 1;
    this.request(this.eye.distanceTo(this.position) / zoom);
    super.update(camera);
  }
}

function finish(part: Mesh, surfaces: NavalMaterials, night: { value: number }, close: boolean) {
  const source = part.material as MeshStandardMaterial;
  const name = source.name;
  // 최원경은 벽과 지붕의 색을 정점에 굽고, 불빛만 따로 그린다.
  if (name === "lamps") {
    const windows = new MeshBasicMaterial({ vertexColors: true });
    part.onBeforeRender = () => {
      const t = night.value;
      windows.color.setRGB(0.13 + 2.2 * t, 0.62 + 1.71 * t, 1.95 + 0.38 * t);
    };
    part.material = windows;
    source.dispose();
    return;
  }
  const mat = surfaces[name as NavalSurface]?.clone() ?? new MeshStandardMaterial();
  mat.vertexColors = true;
  mat.name = name;
  part.material = mat;
  source.dispose();

  if (name === "pane") {
    mat.color.setHex(0x6494ac);
    mat.roughness = 0.19;
    mat.emissive.setHex(0xffac51);
    part.onBeforeRender = () => { mat.emissiveIntensity = night.value * 1.68; };
  } else if (name === "lit" || name === "guide") {
    mat.color.setHex(name === "lit" ? 0xe5bd7d : 0x96dff4);
    mat.emissive.setHex(name === "lit" ? 0xff9d39 : 0x74dfff);
    part.onBeforeRender = () => { mat.emissiveIntensity = 0.27 + night.value * 2.4; };
  } else {
    part.castShadow = close && name !== "paving";
    part.receiveShadow = close;
  }
}

export const headquarters: NavalBaseStructure = {
  ...headquartersBounds,
  build(ctx, _buckets, parent) {
    const requested = new Set<string>();
    const { materials, release } = acquireNavalMaterials();
    let disposed = false;
    const lod = new Admiralty(distance => {
      if (distance < FAR + 65) load("-mid", MID);
      if (distance < MID + 55) load("", 0);
    });

    function load(suffix: string, distance: number) {
      if (disposed || requested.has(suffix)) return;
      const url = files[`./admiralty${suffix}.glb.gz`];
      if (!url) return;
      requested.add(suffix);
      void loadNavalModel(url).then(({ scene }) => {
        scene.traverse(part => {
          if (!(part instanceof Mesh)) return;
          if (disposed) {
            part.geometry.dispose();
            part.material.dispose();
            return;
          }
          finish(part, materials, ctx.core.meadowNightUniform, distance === 0);
        });
        if (disposed) return;
        scene.visible = lod.levels.length === 0;
        lod.addLevel(scene, distance, 0.075);
        ctx.core.options?.onAssetMounted?.(scene);
      }).catch((error: unknown) => {
        if (!disposed) console.warn("[the-world] Failed to load headquarters", error);
      });
    }

    parent.add(lod);
    load("-far", FAR);
    return () => {
      disposed = true;
      release();
    };
  },
};
