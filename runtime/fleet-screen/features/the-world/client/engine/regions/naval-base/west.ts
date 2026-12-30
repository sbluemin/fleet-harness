import {
  AdditiveBlending, DoubleSide, Group, LOD, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Vector3,
  type BufferGeometry, type Material,
} from "three";
import { staticBatch } from "./static-batch.js";
import { disposeObjectTree } from "../../instanced-buckets.js";
import { registerFlame } from "../../scene/scene-ambient.js";
import type { SceneContext } from "../../scene/scene-context.js";
import { addContactShadow } from "../../scene/scene-props.js";
import { addGrassClearBox } from "../../scene/scene-spatial.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { loadNavalModel } from "./load-model.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "./materials.js";
import type { NavalBaseStructure } from "./structures.js";
import { avenue, barracks, curtain, fixtures, furniture, westBounds } from "./west-layout.js";
import { worldAsset } from "../../../world-assets.js";

const { gate, plazaY, windmill, campfire } = base;

function finish(name: string, materials: NavalMaterials, night: { value: number }): Material {
  if (name === "wash") {
    // Lamplight on the walls. The vertex paint fades to black, so by day it adds nothing.
    const light = new MeshBasicMaterial({
      name, vertexColors: true, blending: AdditiveBlending, transparent: true, depthWrite: false, fog: false,
    });
    light.onBeforeRender = () => { light.color.setScalar(night.value); };
    return light;
  }
  // Rooms with the lights out keep the same glass by day.
  const source = materials[(name === "pane" ? "glass" : name) as NavalSurface];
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
  if (name === "plaster") mat.roughness = 0.88;
  const windowLight = name === "glass" || name === "windows";
  if (name === "glow" || windowLight || name === "guide") {
    mat.emissive.setHex(windowLight ? 0xff9b45 : name === "guide" ? 0x7edaff : 0xffb656);
    mat.onBeforeRender = () => {
      mat.emissiveIntensity = windowLight ? night.value * 1.45 : 0.36 + night.value * 2.1;
    };
  }
  return mat;
}

/** west.glb의 Well_paint는 두레박 끈과 수면을 한 메시로 묶었다. 돌 테두리 아래쪽만 분리한다. */
function splitWellWater(paint: BufferGeometry, material: Material): Mesh | null {
  const index = paint.index;
  if (!index) return null;
  const position = paint.getAttribute("position");
  const rope: number[] = [];
  const water: number[] = [];
  const rim = 0.98;
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    const below = Math.max(position.getY(a), position.getY(b), position.getY(c)) < rim;
    (below ? water : rope).push(a, b, c);
  }
  if (!water.length) return null;
  paint.setIndex(rope);
  // 공용 우물 재질은 테두리 아래에서 반지름 1을 물가로 본다. 원본 수위와 외곽선은 그대로 둔다.
  const radius = 0.74;
  const disk = paint.clone().setIndex(water).translate(0, -rim, 0).scale(1 / radius, 1, 1 / radius);
  const mesh = new Mesh(disk, material);
  mesh.position.y = rim;
  mesh.scale.set(radius, 1, radius);
  return mesh;
}

function assemble(ctx: SceneContext, model: Group, materials: NavalMaterials) {
  const parts = new Map<string, Mesh<BufferGeometry, MeshStandardMaterial>[]>();
  const palette = new Map<string, Material>();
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
    mesh.receiveShadow = parent !== far;
    mesh.castShadow = parent !== far && !["guide", "glow", "pane", "paving", "paint", "wash"].includes(name);
    parent.add(mesh);
  }

  // Batch local static geometry by finish. The moving rotor keeps its own pivot.
  function batch(parent: Group, sites: readonly {
    model: string; x: number; z: number; yaw?: number; scale?: number; width?: number;
  }[]) {
    const groups = new Map<string, BufferGeometry[]>();
    for (const { model: id, x, z, yaw = 0, scale = 1, width } of sites) {
      const matrix = new Matrix4().makeRotationY(yaw).scale(new Vector3(scale, scale, width === undefined ? scale : width / 9))
        .setPosition(x - gate.x, 0, z - gate.z);
      for (const part of parts.get(id) ?? []) {
        const name: string = part.material.name;
        const group = groups.get(name) ?? [];
        const geometry = part.geometry.clone();
        if (id === "Well" && name === "paint") {
          const water = splitWellWater(geometry, ctx.materials.matWaterTile);
          if (water) {
            water.applyMatrix4(matrix);
            parent.add(water);
          }
        }
        group.push(geometry.applyMatrix4(matrix));
        groups.set(name, group);
      }
    }
    for (const [name, geometries] of groups) {
      attach(parent, staticBatch(geometries, palette.get(name)!), name);
    }
  }
  batch(near, [{ ...gate, model: "Gate" }, { ...gate, model: "Walk" }, ...barracks, ...curtain, ...avenue, ...furniture, ...fixtures]
    .sort((a, b) => a.z - b.z));
  // The skyline and wall share two vertex-painted batches. Only windows emit at night.
  batch(far, [
    { ...gate, model: "Horizon" },
    ...barracks.map(b => ({ ...b, model: "Sky" + b.model })),
    ...curtain.map(span => ({ ...span, model: "SkyWall" })),
  ]);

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
    async function mount() {
      const url = worldAsset("regions/naval-base/west.glb.gz");
      const { scene } = await loadNavalModel(url);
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
      release();
    };
  },
};
