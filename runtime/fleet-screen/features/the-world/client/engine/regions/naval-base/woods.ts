import {
  Color, Group, InstancedMesh, LOD, Mesh, MeshStandardMaterial, Object3D, Vector3, type Camera,
} from "three";
import { disposeObjectTree } from "../../instanced-buckets.js";
import { createTreeMaterial } from "../../meadow-tree-models.js";
import type { SceneContext } from "../../scene/scene-context.js";
import { addContactShadow } from "../../scene/scene-props.js";
import { queueInstancedSlot } from "../../scene/scene-slot-queue.js";
import { addGrassClearBox, addGrassClearZone } from "../../scene/scene-spatial.js";
import { getTerrainBaseHeight } from "../../scene/scene-terrain.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { loadNavalModel } from "./load-model.js";
import { acquireNavalMaterials, type NavalMaterials, type NavalSurface } from "./materials.js";
import type { NavalBaseStructure } from "./structures.js";
import { MONUMENT, PAVILION, WOODS_LANTERNS, WOODS_PLANTS, WOODS_TRAIL, woodsBounds } from "./woods-layout.js";

const HIDE_DISTANCE = 230;
// 모서리를 기준으로 서쪽 숲길과 북쪽 정원을 따로 끈다. 광장에서는 북쪽 전체가 사령부에 가린다.
const SPLIT_X = 282;
const halls = { x0: 279, x1: 391, front: -62, back: -90 };

/** 사령부 앞 지상에서는 건물이 북쪽 정원을 다 가리므로 그리지 않는다. */
function hiddenByHeadquarters({ x, y, z }: Vector3): boolean {
  if (z < halls.front || y > 24) return false;
  // 정원 양 끝을 잇는 시선이 건물 앞뒤 벽을 모두 지나면 그 안쪽도 모두 가린다.
  return [[SPLIT_X - 3, -92], [360, -92], [SPLIT_X - 3, -128], [360, -128]].every(([gx, gz]) =>
    [halls.front, halls.back].every(wall => {
      const at = x + (gx! - x) * (wall - z) / (gz! - z);
      return at > halls.x0 && at < halls.x1;
    }));
}

class Garden extends LOD {
  private readonly eye = new Vector3();

  constructor(private readonly screened: boolean) {
    super();
  }

  override update(camera: Camera): void {
    super.update(camera);
    const near = this.levels[0]?.object;
    if (this.screened && near?.visible && hiddenByHeadquarters(this.eye.setFromMatrixPosition(camera.matrixWorld))) {
      near.visible = false;
    }
  }
}

/** 텍스처가 없는 흙과 자연석에 잔결을 준다. 먼 곳에서는 지운다. */
function roughen(mat: MeshStandardMaterial): void {
  mat.customProgramCacheKey = () => "naval-woods-trail";
  mat.onBeforeCompile = shader => {
    shader.vertexShader = `varying vec3 vGrit;\n${shader.vertexShader}`
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGrit = position;");
    shader.fragmentShader = `varying vec3 vGrit;
      float grit(vec3 p) {
        vec3 c = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        vec4 i = dot(c, vec3(1, 157, 113)) + vec4(0, 1, 157, 158);
        vec4 v = mix(fract(sin(i) * 43758.5453), fract(sin(i + 113.0) * 43758.5453), f.z);
        vec2 r = mix(v.xz, v.yw, f.x);
        return mix(r.x, r.y, f.y) - 0.5;
      }
      ${shader.fragmentShader}`.replace("#include <color_fragment>", `#include <color_fragment>
        float near = 1.0 - smoothstep(0.02, 0.09, length(fwidth(vGrit)));
        diffuseColor.rgb *= 1.0 + 0.2 * grit(vGrit * 3.1) + near * (0.34 * grit(vGrit * 13.0) + 0.3 * grit(vGrit * 37.0));`);
  };
}

function finish(name: string, materials: NavalMaterials, night: { value: number }): MeshStandardMaterial {
  const source = materials[name as NavalSurface];
  const mat = source?.clone() ?? new MeshStandardMaterial({ roughness: 0.94 });
  mat.name = name;
  mat.vertexColors = true;
  if (name === "trail") roughen(mat);
  if (name === "glow") {
    mat.emissive.setHex(0xffb656);
    mat.onBeforeRender = () => { mat.emissiveIntensity = 0.3 + night.value * 2.3; };
  }
  return mat;
}

function assemble(ctx: SceneContext, model: Group, materials: NavalMaterials): Group {
  const root = new Group();
  root.name = "naval-woods";
  const sides = [false, true].map(screened => {
    const lod = new Garden(screened);
    lod.position.set(screened ? 322 : 273, base.plazaY, screened ? -108 : -74);
    const near = new Group();
    lod.addLevel(near, 0);
    lod.addLevel(new Group(), HIDE_DISTANCE, 0.06);
    root.add(lod);
    return near;
  });
  const [west, north] = sides as [Group, Group];
  const palette = new Map<string, MeshStandardMaterial>();
  const leaves = createTreeMaterial({
    uTime: ctx.core.windTimeUniform, uNight: ctx.core.meadowNightUniform, uSnow: ctx.core.meadowSnowUniform,
  });
  const plants = new Map<string, Mesh>();
  model.traverse(part => {
    if (!(part instanceof Mesh)) return;
    const [area, name] = part.name.split("_") as [string, string];
    if (area === "Plant") {
      plants.set(name, part);
      return;
    }
    let mat = name === "flora" ? leaves : palette.get(name);
    if (!mat) palette.set(name, mat = finish(name, materials, ctx.core.meadowNightUniform));
    const side = area === "West" ? west : north;
    const mesh = new Mesh(part.geometry.clone(), mat);
    mesh.position.copy(side.parent!.position).negate();
    mesh.castShadow = name !== "trail" && name !== "glow" && name !== "paving";
    mesh.receiveShadow = true;
    side.add(mesh);
  });

  const dummy = new Object3D();
  const tint = new Color();
  function plant(
    names: readonly string[], sites: readonly (readonly [number, number])[], height: number, vary: number,
  ) {
    for (const side of [west, north]) {
      names.forEach((name, kind) => {
        const source = plants.get(name);
        const mine = sites.map((site, i) => ({ site, i }))
          .filter(({ site: [x], i }) => (x < SPLIT_X) === (side === west) && i % names.length === kind);
        if (!source || !mine.length) return;
        const mesh = new InstancedMesh(source.geometry.clone(), leaves, mine.length);
        mesh.name = `woods-${name}`;
        const origin = side.parent!.position;
        mine.forEach(({ site: [x, z], i }, slot) => {
          const size = height * (1 + vary * Math.sin(i * 2.4 + x));
          dummy.position.set(x, getTerrainBaseHeight(ctx, x, z) - 0.04 * size, z).sub(origin);
          dummy.rotation.set(0, i * 2.4, 0);
          dummy.scale.setScalar(size);
          dummy.updateMatrix();
          mesh.setMatrixAt(slot, dummy.matrix);
          const warm = Math.sin(i * 5.1) * 0.5;
          mesh.setColorAt(slot, tint.setRGB(1 + warm * 0.1, 1 + warm * 0.06, 1 - warm * 0.06));
        });
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        side.add(mesh);
      });
    }
  }
  plant(["PineA", "PineB"], WOODS_PLANTS.pines, 9.6, 0.13);
  plant(["ShrubA", "ShrubB"], WOODS_PLANTS.shrubs, 1, 0.2);
  return root;
}

function clearGround(ctx: SceneContext): void {
  for (let i = 1; i < WOODS_TRAIL.length; i++) {
    const [x, z] = WOODS_TRAIL[i - 1]!, [X, Z] = WOODS_TRAIL[i]!;
    // 풀 상자의 긴 변은 local Z다.
    addGrassClearBox(ctx, (x + X) / 2, (z + Z) / 2, 1.55, Math.hypot(X - x, Z - z) / 2 + 0.6, Math.atan2(X - x, Z - z));
  }
  addGrassClearZone(ctx, MONUMENT.x, MONUMENT.z, MONUMENT.courtRadius + 0.4);
  addGrassClearZone(ctx, PAVILION.x, PAVILION.z, PAVILION.radius + 0.7);
}

/** 사령부 뒤편의 소나무 숲길, 기념비 정원, 전망 정자. */
export const woods: NavalBaseStructure = {
  ...woodsBounds,
  build(ctx, buckets, parent) {
    const { materials, release } = acquireNavalMaterials();
    clearGround(ctx);
    for (const [x, z] of WOODS_PLANTS.pines) addContactShadow(ctx, buckets, x, z, 1);
    for (const [x, z] of WOODS_LANTERNS) {
      const y = getTerrainBaseHeight(ctx, x, z);
      ctx.architecture.lampGroundAnchors.push(new Vector3(x, y, z));
      // 광원은 앵커보다 1.85m 위에 놓인다. 석등의 화창은 그보다 낮다.
      ctx.architecture.streetlampAnchors.push(new Vector3(x, y - 0.35, z));
      addContactShadow(ctx, buckets, x, z, 0.42);
    }
    ctx.architecture.lampGroundAnchors.push(new Vector3(PAVILION.x, PAVILION.floorY, PAVILION.z));
    ctx.architecture.streetlampAnchors.push(new Vector3(PAVILION.x, PAVILION.floorY + 0.7, PAVILION.z));
    WOODS_PLANTS.ferns.forEach(([x, z], i) => queueInstancedSlot(ctx, "fern-cluster", {
      x, z, y: getTerrainBaseHeight(ctx, x, z), rotationY: i * 2.4, scale: 0.9 + 0.25 * Math.sin(i * 1.7),
    }));
    WOODS_PLANTS.rocks.forEach(([x, z], i) => queueInstancedSlot(ctx, "mossy-boulder", {
      x, z, y: getTerrainBaseHeight(ctx, x, z) - 0.06, rotationY: i * 1.9, scale: 0.62 + 0.14 * Math.sin(i * 2.3),
    }));

    let disposed = false;
    async function mount() {
      const { scene } = await loadNavalModel(new URL("./woods.glb.gz", import.meta.url));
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
      if (!disposed) console.warn("[the-world] Headquarters woods", error);
    });
    return () => {
      disposed = true;
      release();
    };
  },
};
