import { Group, InstancedMesh, Mesh, MeshStandardMaterial, Scene, type Matrix4, type Object3D } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadNavalModel } from "./naval-base/load-model.js";
import type { RegionStageContext } from "./region-contract.js";

const urls = import.meta.glob<string>("../../assets/models/landmarks/*.glb", {
  eager: true, query: "?url", import: "default",
});
const loader = new GLTFLoader();
const models = new WeakMap<RegionStageContext, Group | Promise<Group>>();

// Near-stage compilation must include the instanced and illuminated variants.
const mounts = new WeakMap<RegionStageContext, Promise<void>[]>();

export function pendingLandmarkMounts(ctx: RegionStageContext): Promise<void>[] {
  return mounts.get(ctx) ?? [];
}

// One file per region. The far stage also warms up its matching close views.
function load(ctx: RegionStageContext): Group | Promise<Group> {
  const cached = models.get(ctx);
  if (cached) return cached;
  const id = ctx.placement.id;
  const url = urls[`../../assets/models/landmarks/${id}.glb`];
  if (!url) return Promise.reject(new Error(`Missing landmark file for ${id}`));
  const pending = (id === "alpine" || id === "springs" ? loadNavalModel(url) : loader.loadAsync(url)).then(({ scene }) => {
    models.set(ctx, scene);
    return scene;
  }).catch((error: unknown) => {
    models.delete(ctx);
    throw error;
  });
  models.set(ctx, pending);
  return pending;
}

// The palette lives in COLOR_0. Reuse the world's snow and night uniforms.
export function paintedLandmark(ctx: RegionStageContext): MeshStandardMaterial {
  const source = ctx.materials.roof;
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 0.78 });
  m.customProgramCacheKey = () => "the-world-landmark";
  m.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>
       totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.85, 0.78) * mix(0.14, 0.045, uNight);`,
    );
  };
  return m;
}

type Part = "Bath" | "BathFar" | "Lotus" | "LotusFar" | "BelfryFar"
  | "Hall" | "HallFar" | "Panes" | "Dome" | "DomeFar" | "Compass"
  | "Keep" | "KeepFar" | "Gate" | "Guardian" | "Column" | "Tablet";

export function landmark(
  ctx: RegionStageContext, name: Part, far = false, placements?: readonly Matrix4[],
): Group {
  const root = new Group();
  root.name = name;
  const mount = (model: Group): void => {
    const part = model.getObjectByName(name);
    if (!(part instanceof Mesh)) {
      console.warn(`[the-world] Missing landmark mesh: ${name}`);
      return;
    }
    const material = name === "Panes" ? ctx.materials.window : paintedLandmark(ctx);
    const mesh = placements
      ? new InstancedMesh(part.geometry, material, placements.length)
      : new Mesh(part.geometry, material);
    if (mesh instanceof InstancedMesh) {
      placements?.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
      mesh.computeBoundingSphere();
    }
    mesh.castShadow = !far;
    mesh.receiveShadow = true;
    root.add(mesh);
  };
  mountLandmarkModel(ctx, root, mount, far);
  return root;
}

export function mountLandmarkModel(
  ctx: RegionStageContext, root: Group, mount: (model: Group) => void, far = false,
): void {
  const model = load(ctx);
  if (model instanceof Group) {
    mount(model);
  } else {
    const task = model.then((loaded) => {
      let parent: Object3D | null = root;
      while (parent && !(parent instanceof Scene)) parent = parent.parent;
      if (parent) mount(loaded);
    }).catch((error: unknown) => console.warn(`[the-world] Failed to load ${root.name}`, error));
    if (!far) {
      const pending = pendingLandmarkMounts(ctx);
      pending.push(task);
      mounts.set(ctx, pending);
    }
  }
}
