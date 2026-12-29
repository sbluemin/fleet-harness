import {
  AdditiveBlending, CanvasTexture, CircleGeometry, Color, Group, InstancedMesh, LOD, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Vector3, type BufferGeometry,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { disposeObjectTree } from "../../../instanced-buckets.js";
import { queueMeadowTree } from "../../../meadow-tree-models.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { addContactShadow } from "../../../scene/scene-props.js";
import { NAVAL_BASE_LAYOUT as base } from "../layout.js";
import { loadNavalModel } from "../load-model.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "../materials.js";
import type { NavalBaseStructure } from "../structures.js";
import { createFlags } from "./flags.js";
import {
  AVENUE_LANTERNS, CAFE, type PlazaSite, FLAGS, FOUNTAIN, plazaBounds, PLANTERS, PLAZA_LANTERNS, PLAZA_ORIGIN as origin, PLAZA_SITES, STATUES, STREET_TREES,
} from "./plaza-layout.js";
import { createFountainWater } from "./water.js";
import { worldAsset } from "../../../../world-assets.js";

type Part = Mesh<BufferGeometry, MeshStandardMaterial>;

/** 공유 석재·금속에는 구운 그늘을 정점색으로 곱하고, 유리와 등은 밤에 켠다. */
function finish(name: string, materials: NavalMaterials, night: { value: number }): MeshStandardMaterial {
  const mat = (name === "cozy" ? materials.oak : materials[name as NavalSurface])?.clone() ?? new MeshStandardMaterial({ roughness: 0.76 });
  mat.name = name;
  mat.vertexColors = true;
  const emit = (color: number, day: number, dark: number) => {
    mat.emissive.setHex(color);
    mat.onBeforeRender = () => { mat.emissiveIntensity = day + night.value * dark; };
  };
  if (name === "bronze") {
    mat.color.setHex(0xc98a48);
    mat.metalness = 0.42;
    mat.roughness = 0.4;
    emit(0x5a3416, 0.08, 0.16);
  } else if (name === "pane") {
    mat.color.setHex(0x6fa0b4);
    mat.roughness = 0.18;
    emit(0xffa64c, 0, 1.25);
  } else if (name === "glow") {
    mat.color.setHex(0xfff0cc);
    emit(0xffb45c, 0.42, 2.5);
  } else if (name === "cozy") {
    // 카페 안쪽 나무벽. 갓등이 켜진 밤에도 선반이 보인다.
    mat.emissiveMap = mat.map;
    emit(0xffd2a0, 0.06, 0.34);
  } else if (name === "brass") {
    emit(0x8a5a1c, 0.12, 0.42);
  }
  return mat;
}

/** 가로등·카페·분수 아래에 번지는 밤빛. 낮에는 그리지 않는다. */
function createPools(night: { value: number }): InstancedMesh {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const paint = canvas.getContext("2d")!;
  const glow = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
  glow.addColorStop(0, "#ffffff");
  glow.addColorStop(0.35, "#8a8a8a");
  glow.addColorStop(0.7, "#262626");
  glow.addColorStop(1, "#000000");
  paint.fillStyle = glow;
  paint.fillRect(0, 0, 128, 128);
  const warm = new Color(0xffa24a).multiplyScalar(0.46);
  const spots = [
    ...PLAZA_LANTERNS.map(p => ({ ...p, r: 5.2, color: warm })),
    ...[-3.6, 0, 3.6].map(dx => ({ x: CAFE.x + dx, z: CAFE.z + 5.4, r: 5.6, color: warm })),
    { ...FOUNTAIN, r: 9, color: new Color(0x3cb9d8).multiplyScalar(0.55) },
    ...STATUES.map(p => ({ ...p, r: 3.6, color: warm })),
  ];
  const map = new CanvasTexture(canvas);
  const material = new MeshBasicMaterial({
    map, blending: AdditiveBlending, transparent: true, depthWrite: false, fog: false,
  });
  material.addEventListener("dispose", () => map.dispose());
  const mesh = new InstancedMesh(new CircleGeometry(1, 32).rotateX(-Math.PI / 2), material, spots.length);
  spots.forEach(({ x, z, r, color }, i) => {
    mesh.setMatrixAt(i, new Matrix4().makeScale(r, 1, r).setPosition(x - origin.x, 0.085 + i * 0.0008, z - origin.z));
    mesh.setColorAt(i, color);
  });
  mesh.computeBoundingSphere();
  mesh.renderOrder = 1;
  mesh.onBeforeRender = () => { material.opacity = night.value; };
  return mesh;
}

/** 자리표의 모델을 재질별로 하나씩 합친다. */
function assemble(ctx: SceneContext, model: Group, materials: NavalMaterials): LOD {
  const parts = new Map<string, Part[]>();
  model.traverse(child => {
    if (!(child instanceof Mesh)) return;
    const id = child.name.split("_")[0]!;
    parts.set(id, [...parts.get(id) ?? [], child as Part]);
  });
  const night = ctx.core.meadowNightUniform;
  const palette = new Map<string, MeshStandardMaterial>();
  function batch(group: Group, sites: readonly PlazaSite[], shadows: boolean) {
    const batches = new Map<string, BufferGeometry[]>();
    for (const { model: id, x, z, yaw = 0 } of sites) {
      const matrix = new Matrix4().makeRotationY(yaw).setPosition(x - origin.x, 0, z - origin.z);
      for (const part of parts.get(id) ?? []) {
        const name = part.material.name;
        batches.set(name, [...batches.get(name) ?? [], part.geometry.clone().applyMatrix4(matrix)]);
      }
    }
    for (const [name, geometries] of batches) {
      const material = palette.get(name) ?? finish(name, materials, night);
      palette.set(name, material);
      const mesh = new Mesh(mergeGeometries(geometries), material);
      for (const geometry of geometries) geometry.dispose();
      mesh.receiveShadow = shadows;
      // 잎과 꽃잎의 그림자는 안쪽 덩어리가 대신한다.
      mesh.castShadow = shadows && name !== "glow" && name !== "pane" && name !== "leaf";
      group.add(mesh);
    }
  }
  const near = new Group();
  const far = new Group();
  // 시작 자리에서는 등 뒤의 분수와 안벽을 그리지 않도록 세 구역으로 나눈다.
  // 멀리 떨어진 전망대 의자도 따로 묶어, 그 앞에서 안벽 전체를 그리지 않는다.
  const quay = PLAZA_SITES.filter(p => p.x > 380 && p.x < 400);
  const inland = PLAZA_SITES.filter(p => p.x <= 380);
  batch(near, quay, true);
  batch(near, PLAZA_SITES.filter(p => p.x >= 400), true);
  batch(near, inland.filter(p => p.z < -20), true);
  batch(near, inland.filter(p => p.z >= -20), true);
  batch(far, [{ model: "Far", ...origin }], false);
  const wind = { uTime: ctx.core.windTimeUniform, uNight: night, uSnow: ctx.core.meadowSnowUniform };
  const water = createFountainWater(wind);
  water.position.set(FOUNTAIN.x - origin.x, 0, FOUNTAIN.z - origin.z);
  near.add(water, createFlags(FLAGS, origin, wind), createPools(night));
  const lod = new LOD();
  lod.name = "naval-plaza";
  lod.position.set(origin.x, base.plazaY, origin.z);
  lod.addLevel(near, 0);
  lod.addLevel(far, 165, 0.08);
  return lod;
}

export const plaza: NavalBaseStructure = {
  ...plazaBounds,
  build(ctx, buckets, parent) {
    const { materials, release } = acquireNavalMaterials();
    STREET_TREES.forEach(({ x, z, kind, scale }, i) => {
      queueMeadowTree(ctx, parent, kind, 5.6, { x, y: base.plazaY, z, rotationY: i * 2.4, scale, toneSeed: (i * 0.37) % 1 });
    });
    for (const { x, z } of STREET_TREES) addContactShadow(ctx, buckets, x, z, 1.5, 1.5, 0, 0.05);
    for (const { x, z } of PLAZA_LANTERNS) ctx.architecture.lampGroundAnchors.push(new Vector3(x, base.plazaY, z));
    for (const { x, z } of PLANTERS) addContactShadow(ctx, buckets, x, z, 1.14);
    for (const { x, z } of AVENUE_LANTERNS) {
      addContactShadow(ctx, buckets, x, z, 0.48);
      ctx.architecture.streetlampAnchors.push(new Vector3(x, base.plazaY + 0.18, z));
      ctx.architecture.streetlampPoles.push({ x, z, yaw: 0 });
    }
    let disposed = false;
    async function mount() {
      const { scene } = await loadNavalModel(worldAsset("regions/naval-base/plaza/plaza.glb.gz"));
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
      if (!disposed) console.warn("[the-world] Failed to load plaza", error);
    });
    return () => {
      disposed = true;
      release();
    };
  },
};
