import { Group, Mesh, MeshBasicMaterial, MeshStandardMaterial } from "three";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "../../engine/regions/naval-base/materials.js";
import type { NavalBaseStructure } from "../../engine/regions/naval-base/structures.js";
import { createWindowRooms } from "../../engine/regions/naval-base/window-rooms.js";
import type { WorldAssetRegistry } from "../../engine/world-asset-registry.js";
import { GALLERY_BOUNDS, GALLERY_SITE } from "./site.js";
import { worldAsset } from "../../world-assets.js";

interface GalleryBuilding {
  materials: NavalMaterials;
  update(distance: number, night: number, inside: boolean): void;
}

// A rebuild replaces the world epoch while the activity (camera, selection and visitor) stays alive.
export const buildings = new WeakMap<WorldAssetRegistry, GalleryBuilding>();

// The display windows and the sign carry their light in vertex colours.
function lightShowcase(part: Mesh, night: { value: number }) {
  const material = new MeshBasicMaterial({ vertexColors: true });
  material.name = "showcase";
  part.material = material;
  part.onBeforeRender = () => { material.color.setScalar(1.12 - night.value * .3); };
}

export function dressGallery(scene: Group, materials: NavalMaterials, night = { value: 0 }) {
  const lights: MeshStandardMaterial[] = [];
  scene.traverse(node => {
    if (!(node instanceof Mesh) || !(node.material instanceof MeshStandardMaterial)) return;
    const previous = node.material;
    const name = previous.name;
    if ((name === "pane" || name === "glass") && node.geometry.hasAttribute("uv1")) {
      node.material = createWindowRooms(name === "pane", night);
      previous.dispose();
    } else if (name === "showcase") {
      lightShowcase(node, night);
      previous.dispose();
    } else if (Object.hasOwn(materials, name)) {
      // The epoch owns the cloned material. Its texture maps live until the last naval building releases them.
      node.material = materials[name as NavalSurface].clone();
      previous.dispose();
    } else if (name === "amber" || name === "guide") {
      const light = materials.glass.clone();
      light.name = name;
      light.emissive.setHex(name === "guide" ? 0xb7eaff : 0xffa04c);
      if (name === "amber") {
        light.map = null;
        light.color.setHex(0xe8c48c);
      }
      node.material = light;
      previous.dispose();
      lights.push(light);
    }
    node.receiveShadow = true;
  });
  return lights;
}

// The far GLB bakes the masonry into one vertex-coloured mesh and all glazing
// into another. Keep the cool beacon and warm windows in a single draw.
function dressDistantGallery(scene: Group) {
  let illuminate: ((night: number) => void) | undefined;
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.castShadow = node.receiveShadow = false;
    if (!(node.material instanceof MeshStandardMaterial) || node.material.name !== "distant-lights") return;
    node.material.dispose();
    const glass = new MeshBasicMaterial({ vertexColors: true });
    // Normalized bytes store the night hues at 1 / peak beacon intensity.
    const peak = 2.46;
    glass.color.setScalar(peak);
    node.material = glass;
    const colors = node.geometry.getAttribute("color");
    const nightColors = colors.clone();
    let last = -1;
    illuminate = night => {
      const step = Math.round(night * 255);
      if (last === step) return;
      last = step;
      const day = (1 - night) / peak;
      for (let i = 0; i < colors.count; i++) {
        const r = nightColors.getX(i), g = nightColors.getY(i), b = nightColors.getZ(i);
        const beacon = b > r;
        colors.setXYZ(i,
          r * night + day * (beacon ? .19 : .087),
          g * night + day * (beacon ? .36 : .203),
          b * night + day * (beacon ? .44 : .337),
        );
      }
      colors.needsUpdate = true;
    };
  });
  return illuminate;
}

const { x, y, z, yaw } = GALLERY_SITE;
const body = { kind: "building", minY: 0, height: 8 } as const;
export const exhibition: NavalBaseStructure = {
  footprints: [GALLERY_BOUNDS],
  occluders: [
    ...[-5, 0, 5].flatMap(dx => [-2.75, 2.75].map(dz => ({ ...body, x: x + dx, z: z + dz, radius: 3.24 }))),
    ...[-3, 3].map(dx => ({ ...body, x: x + dx, z, minY: 8, height: 11, radius: 4.35 })),
    { ...body, x, z, minY: 11, height: 15, radius: 2.45 },
  ],
  build(ctx, _buckets, parent) {
    const urls = [
      worldAsset("activities/gallery/gallery.glb.gz"),
      worldAsset("activities/gallery/gallery-mid.glb.gz"),
      worldAsset("activities/gallery/gallery-far.glb.gz"),
    ] as const;
    const key = ctx.core.assetRegistry;
    const { materials, release } = acquireNavalMaterials();
    const root = new Group();
    root.name = "naval-exhibition";
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    parent.add(root);
    let active = -1;
    let wanted = -1;
    let disposed = false;
    const failed = new Set<number>();
    let lights: MeshStandardMaterial[] = [];
    let distantLights: ((night: number) => void) | undefined;
    let model: Group | undefined;
    const nightLevel = { value: 0 };
    function request(level: number) {
      wanted = level;
      if (active === level || failed.has(level)) return;
      void loadNavalModel(urls[level]!).then(({ scene }) => {
        if (disposed || wanted !== level || active === level) return disposeObjectTree(scene);
        distantLights = level === 2 ? dressDistantGallery(scene) : undefined;
        lights = level === 2 ? [] : dressGallery(scene, materials, nightLevel);
        if (model) {
          root.remove(model);
          disposeObjectTree(model);
        }
        active = level;
        model = scene;
        root.add(scene);
      }, () => {
        if (disposed || wanted !== level) return;
        failed.add(level);
        if (!model && level < 2) request(level + 1);
      });
    }
    buildings.set(key, {
      materials,
      update(distance, night, inside) {
        root.visible = !inside;
        if (inside) return;
        const close = distance < (wanted === 0 ? 46 : 38);
        const medium = distance < (wanted === 1 ? 150 : 128);
        const level = close ? 0 : medium ? 1 : 2;
        if (wanted !== level) request(level);
        nightLevel.value = night;
        distantLights?.(night);
        for (const lamp of lights) {
          if (lamp.name === "guide") lamp.emissiveIntensity = .36 + night * 2.1;
          else lamp.emissiveIntensity = .22 + night * 1.5;
        }
      },
    });
    return () => {
      disposed = true;
      buildings.delete(key);
      release();
    };
  },
};
