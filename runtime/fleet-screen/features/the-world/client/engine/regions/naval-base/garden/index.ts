import { Color, DoubleSide, Group, InstancedMesh, LOD, Mesh, MeshStandardMaterial, Object3D, Vector3, type BufferGeometry } from "three";
import { disposeObjectTree } from "../../../instanced-buckets.js";
import { createTreeMaterial } from "../../../meadow-tree-models.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { addContactShadow } from "../../../scene/scene-props.js";
import { addGrassClearBox, addGrassClearZone } from "../../../scene/scene-spatial.js";
import { addTree } from "../../../scene/scene-vegetation.js";
import { createNavalTrees, type NavalTreeSite } from "../greens.js";
import { NAVAL_BASE_LAYOUT } from "../layout.js";
import { useBoxBounds } from "../static-batch.js";
import { loadNavalModel } from "../load-model.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "../materials.js";
import type { NavalBaseStructure } from "../structures.js";
import {
  BANDSTAND, GARDEN_BENCHES, GARDEN_BRIDGE, GARDEN_LAMPS, GARDEN_ORIGIN, GARDEN_PATHS, GARDEN_TREES, GREAT_OAK, GREENHOUSE,
  GREENHOUSE_WALLS, PARTERRE, PERGOLA, POND, pondReach,
} from "./garden-layout.js";
import { plantGarden } from "./garden-planting.js";
import { keepLeafNormals } from "./leaf-normals.js";
import { createPondLife, createPondWater } from "./garden-pond.js";
import { worldAssets } from "../../../../world-assets.js";

const files = worldAssets("regions/naval-base/garden/");
const { plazaY } = NAVAL_BASE_LAYOUT;
// 정원 안 어디서나 가까운 모델을 쓰고, 성벽 밖에서는 윤곽만 남긴다.
const MID = 98;
const FAR = 215;

// 전나무와 꽃나무는 가로수와 같은 기지 모델로 심는다. 키와 가림 높이는 초원 나무와 같다.
const BASE_TREES = { pine: { kind: "Fir", height: 4.16, crown: 1.38, from: 0.72, to: 4.85 },
  blossom: { kind: "Pear", height: 3.35, crown: 1.72, from: 0.95, to: 4.65 } } as const;
const baseTrees = GARDEN_TREES.flatMap(([x, z, scale, kind]) => kind === "pine" || kind === "blossom"
  ? [{ x, z, scale, ...BASE_TREES[kind] }] : []);

function finish(name: string, surfaces: NavalMaterials, night: { value: number }): MeshStandardMaterial {
  const mat = name === "glass" ? new MeshStandardMaterial() : surfaces[name as NavalSurface]?.clone() ?? new MeshStandardMaterial();
  mat.name = name;
  mat.vertexColors = true;
  if (name === "glass") {
    // 안의 식물이 밖에서도 보이도록 얇은 유리만 남기고, 밤에는 실내등이 비친다.
    mat.color.setHex(0xbfe8ec);
    mat.roughness = 0.12;
    mat.transparent = true;
    mat.opacity = 0.2;
    mat.depthWrite = false;
    mat.side = DoubleSide;
    mat.emissive.setHex(0xffa851);
    mat.onBeforeRender = () => {
      mat.emissiveIntensity = night.value * 0.62;
      mat.opacity = 0.2 - night.value * 0.07;
    };
  } else if (name === "glow") {
    mat.color.setHex(0xffe0a6);
    mat.emissive.setHex(0xffb04c);
    mat.onBeforeRender = () => { mat.emissiveIntensity = 0.3 + night.value * 2.5; };
  } else if (name === "leaf" || name === "lush" || name === "paint") {
    mat.roughness = 0.88;
    mat.side = DoubleSide;
    if (name === "leaf") {
      mat.customProgramCacheKey = () => "garden-leaf-v1";
      mat.onBeforeCompile = keepLeafNormals;
    }
    if (name === "lush") {
      // 온실 안은 밤에 켜 둔 등을 받는다. 점광원 대신 잎의 색을 그대로 밝힌다.
      mat.customProgramCacheKey = () => "garden-lush-v1";
      mat.onBeforeCompile = shader => {
        shader.uniforms["uNight"] = night;
        shader.fragmentShader = `uniform float uNight;
        ${shader.fragmentShader.replace("#include <emissivemap_fragment>", /* glsl */ `#include <emissivemap_fragment>
          totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .74, .44) * uNight * .72;
        `)}`;
      };
    }
  }
  return mat;
}

function clearLawn(ctx: SceneContext): void {
  for (const { points, width, loop } of GARDEN_PATHS) {
    const line = loop ? [...points, points[0]!] : points;
    for (let i = 1; i < line.length; i++) {
      const [ax, az] = line[i - 1]!;
      const [bx, bz] = line[i]!;
      const yaw = Math.atan2(bx - ax, bz - az);
      addGrassClearBox(ctx, (ax + bx) / 2, (az + bz) / 2, width / 2 + 0.3, Math.hypot(bx - ax, bz - az) / 2 + 0.5, yaw);
    }
  }
  for (const { x, z, r } of [
    { ...PARTERRE, r: PARTERRE.radius + 0.4 }, { ...GREAT_OAK, r: GREAT_OAK.ring + 0.4 },
    { ...BANDSTAND, r: 14.6 },
  ]) addGrassClearZone(ctx, x, z, r);
  addGrassClearBox(ctx, GREENHOUSE.x, GREENHOUSE.z, GREENHOUSE.wingWidth / 2, GREENHOUSE.half + 0.6);
  addGrassClearBox(ctx, GREENHOUSE.x, GREENHOUSE.z, GREENHOUSE.hall / 2, GREENHOUSE.hall / 2);
  addGrassClearBox(ctx, GARDEN_BRIDGE.x, GARDEN_BRIDGE.z, GARDEN_BRIDGE.width / 2 + 0.2, GARDEN_BRIDGE.half);
  for (let i = 0; i < 40; i++) {
    const a = i * Math.PI / 20;
    const r = pondReach(a) * 0.5;
    addGrassClearBox(ctx, POND.x + r * Math.cos(a), POND.z + r * Math.sin(a), r + 0.1, 1.7, -a);
  }
}

/** 꽃마다 모델 하나를 반복해 그린다. 잎은 그대로 두고 꽃잎에만 자리의 색을 곱한다. */
function createFlora(ctx: SceneContext, models: ReadonlyMap<string, BufferGeometry>): Group {
  const material = createTreeMaterial({
    uTime: ctx.core.windTimeUniform, uNight: ctx.core.meadowNightUniform, uSnow: ctx.core.meadowSnowUniform,
  });
  const shade = material.onBeforeCompile;
  material.side = DoubleSide;
  material.customProgramCacheKey = () => "garden-flora-v1";
  material.onBeforeCompile = (shader, renderer) => {
    shade.call(material, shader, renderer);
    keepLeafNormals(shader);
    shader.vertexShader = shader.vertexShader
      .replace("#include <color_vertex>", "vColor = vec4(color.rgb * mix(vec3(1.), instanceColor.rgb, step(.5, uv.x)), 1.);")
      .replace("float top =", "transformed.xz += vec2(sin(treePhase * 1.3), cos(treePhase)) * .035 * position.y * position.y;\n        float top =");
  };
  const root = new Group();
  root.name = "garden-flora";
  const pose = new Object3D();
  const tint = new Color();
  for (const [kind, sites] of plantGarden()) {
    const geometry = models.get(kind);
    if (!geometry) continue;
    const mesh = new InstancedMesh(geometry, material, sites.length);
    mesh.name = `garden-${kind}`;
    mesh.receiveShadow = true;
    sites.forEach(({ x, z, height, yaw, tint: hex }, i) => {
      pose.position.set(x - GARDEN_ORIGIN.x, ctx.terrain.sampleBaseHeight(x, z) - plazaY - 0.02, z - GARDEN_ORIGIN.z);
      pose.rotation.y = yaw;
      pose.scale.setScalar(height);
      pose.updateMatrix();
      mesh.setMatrixAt(i, pose.matrix);
      mesh.setColorAt(i, tint.setHex(hex));
    });
    mesh.computeBoundingSphere();
    root.add(mesh);
  }
  return root;
}

const pergolaFeet = Array.from({ length: 6 }, (_, i) => PERGOLA.z0 + (PERGOLA.z1 - PERGOLA.z0) * i / 5)
  .flatMap(z => [-1, 1].map(side => ({ x: PERGOLA.x + side * (PERGOLA.half - 0.1), z, r: 0.26 })));
const bridgePosts = [-1, 1].flatMap(sx => [-1, 1].map(sz => (
  { x: GARDEN_BRIDGE.x + sx * 1.62, z: GARDEN_BRIDGE.z + sz * (GARDEN_BRIDGE.half - 0.35), r: 0.3 })));
const { x: gx, z: gz, hall, half, door } = GREENHOUSE;

export const garden: NavalBaseStructure = {
  footprints: GREENHOUSE_WALLS,
  colliders: [
    { x: gx, z: gz, r: 2.1 }, { ...PARTERRE, r: 1.7 }, { ...GREAT_OAK, r: 3.3 },
    ...[-1, 1].flatMap(a => [-1, 1].map(b => ({ x: gx + a * 4.7, z: gz + b * 4.6, r: 1.15 }))),
    // 문 옆 화분
    ...[-1, 1].flatMap(a => [
      { x: gx + a * (door + 0.95), z: gz - half - 0.75, r: 0.4 }, { x: gx + a * (door + 0.95), z: gz + half + 0.75, r: 0.4 },
      { x: gx + hall / 2 + 0.85, z: gz + a * (door + 0.95), r: 0.48 },
    ]),
    // 피아노와 연주석
    { x: BANDSTAND.x + 2, z: BANDSTAND.z - 0.1, r: 1.35 }, { x: BANDSTAND.x - 2.4, z: BANDSTAND.z + 1.1, r: 0.6 },
    ...pergolaFeet, ...bridgePosts,
    ...baseTrees.map(({ x, z, scale }) => ({ x, z, r: 0.42 * scale })),
    ...GARDEN_LAMPS.map(({ x, z }) => ({ x, z, r: 0.26 })),
    ...GARDEN_BENCHES.flatMap(([x, z, yaw]) => [-0.6, 0, 0.6].map(t => ({ x: x + t * Math.cos(yaw), z: z + t * Math.sin(yaw), r: 0.36 }))),
  ],
  occluders: [
    { ...GREAT_OAK, radius: 1.1, height: 5, kind: "tree" },
    { ...GREAT_OAK, radius: 5.4, minY: 5.6, height: 14, kind: "tree" },
    ...baseTrees.flatMap(({ x, z, scale, crown, from, to }) => [
      { x, z, radius: 0.44 * scale, minY: 0, height: 1.65 * scale, kind: "tree" as const },
      { x, z, radius: crown * scale, minY: from * scale, height: to * scale, kind: "tree" as const },
    ]),
  ],
  build(ctx, buckets, parent) {
    const { materials, release } = acquireNavalMaterials();
    const night = ctx.core.meadowNightUniform;
    clearLawn(ctx);
    for (const [x, z, scale, kind] of GARDEN_TREES) {
      if (kind !== "pine" && kind !== "blossom") addTree(ctx, buckets, parent, x, z, scale, kind);
    }
    const treeSites = baseTrees.map(({ x, z, scale, kind, height }): NavalTreeSite => {
      addContactShadow(ctx, buckets, x, z, 1.44 * scale, 1.44 * scale, 0, 0.004);
      addGrassClearZone(ctx, x, z, 1.22 * scale);
      return { kind, x, z, y: ctx.terrain.sampleBaseHeight(x, z) - 0.11 * scale, height: height * scale, yaw: x * 1.7 + z };
    });
    const glow = ctx.architecture.lampGroundAnchors;
    // 포장이 바닥보다 조금 높아 빛무리도 그 위에 얹는다.
    const paved = plazaY + 0.07;
    for (const { x, z } of [...GARDEN_LAMPS, ...bridgePosts]) glow.push(new Vector3(x, paved, z));
    for (const z of [-10.6, 0, 10.6]) glow.push(new Vector3(gx + (z ? 0 : 3.4), paved, gz + z));
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3;
      glow.push(new Vector3(GREAT_OAK.x + 3.8 * Math.cos(a), paved, GREAT_OAK.z + 3.8 * Math.sin(a)));
    }

    for (const a of [0, 1, 2]) {
      const yaw = BANDSTAND.facing + a * Math.PI * 2 / 3;
      glow.push(new Vector3(BANDSTAND.x + 2.6 * Math.cos(yaw), plazaY + BANDSTAND.floor, BANDSTAND.z + 2.6 * Math.sin(yaw)));
    }

    let disposed = false;
    const root = new LOD();
    root.name = "naval-garden";
    root.position.set(GARDEN_ORIGIN.x, plazaY, GARDEN_ORIGIN.z);
    const pond = createPondWater(ctx, plazaY);
    root.add(pond);
    parent.add(root);
    const palette = new Map<string, MeshStandardMaterial>();

    async function mount(name: string, distance: number, close: boolean): Promise<void> {
      const { scene } = await loadNavalModel(files[`${name}.glb.gz`]!);
      if (disposed) return disposeObjectTree(scene);
      scene.traverse(part => {
        if (!(part instanceof Mesh) || !(part.material instanceof MeshStandardMaterial)) return;
        useBoxBounds(part);
        const key = part.material.name;
        part.material.dispose();
        let material = palette.get(key);
        if (!material) palette.set(key, material = finish(key, materials, night));
        part.material = material;
        part.castShadow = close && key !== "paving" && key !== "glass" && key !== "glow";
        part.receiveShadow = close && key !== "glass";
        if (key === "glass") part.renderOrder = 2;
      });
      root.addLevel(scene, distance, 0.06);
      ctx.core.options?.onAssetMounted?.(scene);
    }
    async function mountFlora(): Promise<void> {
      const { scene } = await loadNavalModel(files["garden-flora.glb.gz"]!);
      if (disposed) return disposeObjectTree(scene);
      const models = new Map<string, BufferGeometry>();
      scene.traverse(part => {
        if (!(part instanceof Mesh)) return;
        models.set(part.name.split("_")[0]!, part.geometry);
        (part.material as MeshStandardMaterial).dispose();
      });
      const near = new LOD();
      near.position.copy(root.position);
      const flora = createFlora(ctx, models);
      const leaf = palette.get("leaf") ?? finish("leaf", materials, night);
      palette.set("leaf", leaf);
      flora.add(...createPondLife(ctx, models.get("Koi")!, models.get("Swan")!, leaf, plazaY));
      near.addLevel(flora, 0);
      near.addLevel(new Group(), 135, 0.05);
      parent.add(near);
      ctx.core.options?.onAssetMounted?.(near);
    }
    async function mountTrees(): Promise<void> {
      const trees = await createNavalTrees(ctx, treeSites);
      if (disposed) return disposeObjectTree(trees);
      parent.add(trees);
      ctx.core.options?.onAssetMounted?.(trees);
    }
    // 먼 윤곽을 먼저 걸어 두고 자세한 모델로 바꾼다.
    void mount("garden-far", FAR, false)
      .then(() => Promise.all([mount("garden-mid", MID, false), mount("garden", 0, true), mountFlora(), mountTrees()]))
      .catch((error: unknown) => {
        if (!disposed) console.warn("[the-world] South garden", error);
      });
    return () => {
      disposed = true;
      release();
    };
  },
};
