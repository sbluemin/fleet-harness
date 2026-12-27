import {
  DoubleSide, Group, InstancedMesh, LOD, Matrix4, Mesh, MeshStandardMaterial, Vector3,
  type BufferGeometry,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { disposeObjectTree } from "../../instanced-buckets.js";
import { registerFlame } from "../../scene/scene-ambient.js";
import type { SceneContext } from "../../scene/scene-context.js";
import { addContactShadow } from "../../scene/scene-props.js";
import { addGrassClearBox } from "../../scene/scene-spatial.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "./materials.js";
import type { NavalBaseStructure } from "./structures.js";
import { avenue, barracks, curtain, furniture, westBounds } from "./west-layout.js";

const { gate, plazaY, windmill, campfire } = base;

function finish(name: string, materials: NavalMaterials, night: { value: number }) {
  const source = materials[name as NavalSurface];
  const mat = source?.clone() ?? new MeshStandardMaterial();
  if (name === "ashlar") {
    mat.normalMap = materials.limestone.normalMap;
    mat.normalScale.copy(materials.limestone.normalScale).multiplyScalar(0.35);
    mat.roughnessMap = materials.limestone.roughnessMap;
    mat.aoMap = materials.limestone.aoMap;
  }
  mat.name = name;
  // The shared maps already supply the albedo. Only custom finishes need vertex paint.
  mat.vertexColors = !source;
  if (name === "paint") mat.side = DoubleSide;
  if (name === "glow" || name === "glass" || name === "guide") {
    mat.emissive.setHex(name === "glass" ? 0xff9b45 : name === "guide" ? 0x7edaff : 0xffb656);
    mat.onBeforeRender = () => {
      mat.emissiveIntensity = name === "glass" ? night.value * 1.45 : 0.36 + night.value * 2.1;
    };
  }
  return mat;
}

function assemble(ctx: SceneContext, model: Group, materials: NavalMaterials) {
  const parts = new Map<string, Mesh<BufferGeometry, MeshStandardMaterial>[]>();
  const palette = new Map<string, MeshStandardMaterial>();
  model.traverse(child => {
    if (!(child instanceof Mesh) || !(child.material instanceof MeshStandardMaterial)) return;
    const id = child.name.split("_")[0]!;
    const name: string = child.material.name;
    if (!palette.has(name)) palette.set(name, finish(name, materials, ctx.core.meadowNightUniform));
    const list = parts.get(id) ?? [];
    list.push(child);
    parts.set(id, list);
  });

  const root = new Group();
  root.name = "naval-west";
  const near = new Group();
  const far = new Group();
  const lod = new LOD();
  lod.position.set(gate.x, plazaY, gate.z);
  lod.addLevel(near, 0);
  lod.addLevel(far, 172, 0.1);
  root.add(lod);
  function attach(parent: Group, mesh: Mesh, name: string) {
    mesh.receiveShadow = true;
    mesh.castShadow = parent !== far && !["guide", "glow", "paving", "paint"].includes(name);
    parent.add(mesh);
  }

  // Batch local static geometry by finish. The moving rotor keeps its own pivot.
  function batch(parent: Group, sites: readonly {
    model: string; x: number; z: number; yaw?: number; scale?: number;
  }[]) {
    const groups = new Map<string, BufferGeometry[]>();
    for (const { model: id, x, z, yaw = 0, scale = 1 } of sites) {
      const matrix = new Matrix4().makeRotationY(yaw).scale(new Vector3(scale, scale, scale))
        .setPosition(x - gate.x, 0, z - gate.z);
      for (const part of parts.get(id) ?? []) {
        const name: string = part.material.name;
        const group = groups.get(name) ?? [];
        group.push(part.geometry.clone().applyMatrix4(matrix));
        groups.set(name, group);
      }
    }
    for (const [name, geometries] of groups) {
      const combined = mergeGeometries(geometries);
      for (const geo of geometries) geo.dispose();
      attach(parent, new Mesh(combined, palette.get(name)), name);
    }
  }
  batch(near, [{ ...gate, model: "Gate" }, { ...gate, model: "Walk" }, ...barracks, ...avenue, ...furniture]);
  batch(far, [{ ...gate, model: "Horizon" }, ...barracks.map(b => ({ ...b, model: "Sky" + b.model }))]);

  for (const part of parts.get("Curtain") ?? []) {
    const name: string = part.material.name;
    const mesh = new InstancedMesh(part.geometry.clone(), palette.get(name), curtain.length);
    curtain.forEach(({ x, z, yaw, width }, i) => {
      mesh.setMatrixAt(i, new Matrix4().makeRotationY(yaw).scale(new Vector3(1, 1, width / 9))
        .setPosition(x, plazaY, z));
    });
    mesh.computeBoundingSphere();
    attach(root, mesh, name);
  }
  const rotor = new Group();
  rotor.position.set(windmill.x - gate.x, 5.63, windmill.z - gate.z + 2.28);
  for (const part of parts.get("Rotor") ?? []) {
    const name: string = part.material.name;
    attach(rotor, new Mesh(part.geometry.clone(), palette.get(name)), name);
  }
  near.add(rotor);
  ctx.architecture.customBladePivots.push(rotor);
  return root;
}

export const west: NavalBaseStructure = {
  ...westBounds,
  build(ctx, buckets, parent) {
    const { materials, release } = acquireNavalMaterials();
    const start = base.gateApproach.endX;
    addGrassClearBox(ctx, (start + 299) / 2, gate.z, (299 - start) / 2, 5.05);
    registerFlame(ctx, campfire.x, plazaY + 0.19, campfire.z);
    for (const site of [...avenue, ...furniture]) {
      const { x, z, model } = site;
      if (model === "Lantern") ctx.architecture.lampGroundAnchors.push(new Vector3(x, plazaY, z));
      if (model !== "Court") addContactShadow(ctx, buckets, x, z, model === "Lantern" ? 0.45 : 1.05);
    }
    for (const sign of [-1, 1]) {
      ctx.architecture.lampGroundAnchors.push(new Vector3(gate.x - 5, plazaY, gate.z + sign * 5));
    }
    let disposed = false;
    const controller = new AbortController();
    async function mount() {
      const url = new URL("../../../assets/models/naval-base/west.glb.gz", import.meta.url);
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || !response.body) throw new Error(`West gate request failed (${response.status})`);
      const bytes = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
      if (disposed) return;
      const { scene } = await new GLTFLoader().parseAsync(bytes, "");

      try {
        if (disposed) return;
        const root = assemble(ctx, scene, materials);
        parent.add(root);
        ctx.core.options?.onAssetMounted?.(root);
      } finally {
        disposeObjectTree(scene);
      }
    }
    void mount().catch((error: unknown) => {
      if (!disposed) console.warn("[the-world] West gate", error);
    });
    return () => {
      disposed = true;
      controller.abort();
      release();
    };
  },
};
