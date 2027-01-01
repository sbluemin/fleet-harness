/** Blender에서 밑동을 원점에 맞추고 높이 1로 내보낸 정점 색 나무. */
import {
  BufferAttribute,
  type BufferGeometry,
  Color,
  DynamicDrawUsage,
  type Group,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { sortIntoTiles } from "./instanced-buckets.js";
import type { SceneContext } from "./scene/scene-context.js";
import { rangeSpanFor } from "./scene/scene-instance-range.js";
import { ownMat } from "./scene/scene-materials.js";
import { keepLeafNormals } from "./regions/naval-base/garden/leaf-normals.js";
import { applySpraysAtlas, applyStorybookAtlas } from "./storybook.js";
import { useSolidTreeShadow } from "./tree-shadow.js";
import { createTreeSilhouetteGeometry } from "./tree-silhouettes.js";
import type { InstancedSlotTransform } from "./world-asset-registry.js";
import { worldAssets } from "../world-assets.js";

type TreeKind = "oak" | "pine" | "blossom" | "autumn" | "snow-pine" | "birch" | "cypress" | "willow" | "christmas";
// 같은 수종의 모든 배치는 한 재질을 공유한다.
const SPRAY_TREES = new Set<TreeKind>(["blossom", "oak", "birch", "pine", "cypress"]);
const urls = worldAssets("common/tree-");
const models = new Map<TreeKind, Promise<BufferGeometry>>();
const loader = new GLTFLoader();

// 같은 재질을 쓰는 원경 대체 모형과 아직 UV가 없는 수종은 (0, 0)으로 기존 붓결을 고른다.
function withTreeUv(geometry: BufferGeometry): BufferGeometry {
  if (!geometry.hasAttribute("uv")) {
    geometry.setAttribute("uv", new BufferAttribute(new Uint8Array(geometry.getAttribute("position").count * 2), 2));
  }
  return geometry;
}

// 타일·지역이 사라져도 캐시에 GPU 자원이 남지 않게 원본은 복제용으로만 쓴다.
function loadTree(kind: TreeKind): Promise<BufferGeometry> {
  const cached = models.get(kind);
  if (cached) return cached;
  const url = urls[`${kind === "autumn" ? "maple" : kind}.glb`]!;
  const model = loader.loadAsync(url).then(({ scene }) => {
    const tree = scene.children[0];
    if (!(tree instanceof Mesh) || !tree.geometry.hasAttribute("color")) throw new Error("Missing vertex colors");
    tree.material.dispose();
    return withTreeUv(tree.geometry);
  });
  models.set(kind, model);
  return model;
}

/** 내려받는 동안에는 같은 밑동·높이의 원경 모형을 쓴다. */
function treePreview(kind: TreeKind): BufferGeometry {
  const pointed = kind === "pine" || kind === "snow-pine" || kind === "cypress" || kind === "christmas";
  const geo = createTreeSilhouetteGeometry(pointed ? "pointed" : "round");
  const color = geo.getAttribute("color");
  const leaf = geo.getAttribute("aLeaf");
  for (let i = 0; i < color.count; i += 1) {
    if (leaf.getX(i)) color.setXYZ(i, 0.11, 0.36, 0.14);
  }
  return withTreeUv(geo);
}

interface TreeUniforms {
  readonly uTime: { value: number };
  readonly uNight: { value: number };
  readonly uSnow: { value: number };
}

export function createTreeMaterial(uniforms: TreeUniforms): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.89 });
  mat.customProgramCacheKey = () => mat.userData["sprays"] ? "meadow-tree-sprays" : "meadow-tree-v2";
  mat.onBeforeCompile = (shader) => {
    const sprays = mat.userData["sprays"] === true;
    if (sprays) keepLeafNormals(shader);
    shader.uniforms["uTime"] = uniforms.uTime;
    shader.uniforms["uNight"] = uniforms.uNight;
    shader.uniforms["uSnow"] = uniforms.uSnow;
    // 정점에 구운 명암을 살리고 바람은 밑동부터 제곱으로 키운다. 눈은 위를 향한 가지와 잎에만 쌓인다.
    shader.vertexShader = `varying vec3 vTreePoint;
      uniform float uTime;
      uniform float uSnow;
      uniform float uNight;
      ` + shader.vertexShader.replace("#include <begin_vertex>", /* glsl */ `
        #include <begin_vertex>
        vTreePoint = position;
        #ifdef USE_INSTANCING
        float treePhase = dot(instanceMatrix[3].xz, vec2(0.27, 0.23)) + uTime * 1.42;
        transformed.xz += vec2(sin(treePhase), 0.72 * cos(treePhase * 0.84)) * 0.011 * position.y * position.y;
        #endif
        float top = smoothstep(-0.4, 0.85, objectNormal.y);
        vColor.rgb *= mix(vec3(0.92, 1.00, 1.12), vec3(1.08, 1.04, 0.96), top);
        float frost = smoothstep(0.12, 0.76, objectNormal.y) * smoothstep(0.08, 0.36, position.y);
        vColor.rgb = mix(vColor.rgb, vec3(0.88, 0.94, 1.0), frost * uSnow * 0.86);
        vColor.rgb *= mix(vec3(1.0), vec3(0.79, 0.86, 1.0), uNight);
      `);
    shader.fragmentShader = /* glsl */ `
      uniform float uNight;
      varying vec3 vTreePoint;
      float brushGrain(vec3 p) {
        vec3 cell = floor(p);
        vec3 f = fract(p);
        f = f*f*(3.0-2.0*f);
        vec4 index = dot(cell, vec3(1, 157, 113)) + vec4(0, 1, 157, 158);
        vec4 field = mix(fract(sin(index)*43758.5453), fract(sin(index+113.0)*43758.5453), f.z);
        vec2 row = mix(field.xz, field.yw, f.x);
        return mix(row.x, row.y, f.y) - 0.5;
      }
    ` + shader.fragmentShader.replace("#include <map_fragment>", "").replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        // 수피는 세로결로, 잎은 짧은 붓자국으로 나누고 먼 곳에서 잔결을 지운다.
        vec3 brush = vTreePoint * mix(vec3(65, 6, 65), vec3(31, 42, 31), smoothstep(0.27, 0.46, vTreePoint.y));
        float detail = 1.0 - smoothstep(0.26, 1.14, length(fwidth(brush)));
        #ifdef USE_MAP
        if (vMapUv.x > 0.0) {
          vec4 paint = texture2D(map, vMapUv);
          // 잎가지에는 알파를 그대로 쓰고 불투명한 나뭇결만 거리별로 옅게 한다.
          ${sprays ? `
          if (vMapUv.x < 0.5 || vMapUv.y < 0.5) {
            diffuseColor *= paint;
          } else {
            diffuseColor.rgb *= mix(vec3(1.0), paint.rgb, paint.a * detail);
          }` : `
          diffuseColor.rgb *= mix(vec3(1.0), paint.rgb, paint.a * detail);`}
        } else
        #endif
        if (detail > 0.0) {
          diffuseColor.rgb *= 1.0 + detail * (0.29 * brushGrain(brush) + 0.16 * brushGrain(brush * 2.7));
        }
      `).replace("#include <emissivemap_fragment>", /* glsl */ `
        #include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(0.095, 0.12, 0.13), vec3(0.045, 0.07, 0.12), uNight);
      `);
  };
  return mat;
}

interface TreePlacement extends InstancedSlotTransform {
  readonly fullness?: number;
  readonly tiltX?: number;
  readonly tiltZ?: number;
  readonly toneSeed?: number;
}

/** 수종당 한 번 그린다. 초원은 원경 모델과 같은 구획 중심으로 거리를 판정한다. */
export function mountTreeBatch(
  parent: Group,
  kind: TreeKind,
  height: number,
  placements: readonly TreePlacement[],
  material: MeshStandardMaterial,
  meadow?: SceneContext,
): void {
  if (!placements.length) return;
  if (!material.map && typeof window !== "undefined") {
    if (SPRAY_TREES.has(kind)) {
      material.userData["sprays"] = true;
      applySpraysAtlas(material);
    } else {
      applyStorybookAtlas(material);
    }
    material.needsUpdate = true;
  }
  const mesh = new InstancedMesh(treePreview(kind), material, placements.length);
  mesh.name = `tree-${kind}`;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  const span = meadow && rangeSpanFor();
  const anchors: number[] = [];
  const dummy = new Object3D();
  const tint = new Color();
  let i = 0;
  for (const p of placements) {
    const h = height * (p.scale ?? 1);
    const w = h * (p.fullness ?? 1);
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(p.tiltX ?? 0, p.rotationY ?? 0, p.tiltZ ?? 0);
    dummy.scale.set(w, h, w);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    const warmth = (p.toneSeed ?? 0.5) - 0.5;
    mesh.setColorAt(i++, tint.setRGB(1 + warmth * 0.28, 1 + warmth * 0.17, 1 - warmth * 0.08));
    if (span) anchors.push(p.x, p.z);
  }
  if (meadow && span) {
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor!.setUsage(DynamicDrawUsage);
    meadow.range.ranged = [...meadow.range.ranged, sortIntoTiles(mesh, "tree", anchors, span)];
    meadow.range.centerX = Number.NaN;
    mesh.count = 0;
  } else {
    mesh.computeBoundingSphere();
  }
  parent.add(mesh);
  let disposed = false;
  mesh.addEventListener("dispose", () => { disposed = true; });
  if (typeof window === "undefined") return;
  void loadTree(kind).then((geometry) => {
    if (disposed) return;
    mesh.geometry.dispose();
    mesh.geometry = geometry.clone();
    if (SPRAY_TREES.has(kind)) useSolidTreeShadow(mesh);
    if (!span) mesh.computeBoundingSphere();
  }, (error: unknown) => {
    models.delete(kind);
    console.warn(`[the-world] tree-${kind}`, error);
  });
}

const sprayMaterials = new WeakMap<SceneContext, MeshStandardMaterial>();
const forestMaterials = new WeakMap<SceneContext, MeshStandardMaterial>();
const forests = new WeakMap<Group, Map<TreeKind, TreePlacement[]>>();

/** 한 번의 동기식 월드 재배치가 끝나면 해당 세대의 수종별 배치를 한꺼번에 올린다. */
export function queueMeadowTree(ctx: SceneContext, parent: Group, kind: TreeKind, height: number, p: TreePlacement): void {
  const materials = SPRAY_TREES.has(kind) ? sprayMaterials : forestMaterials;
  let material = materials.get(ctx);
  if (!material) {
    material = ownMat(ctx, createTreeMaterial({
      uTime: ctx.core.windTimeUniform, uNight: ctx.core.meadowNightUniform, uSnow: ctx.core.meadowSnowUniform,
    }));
    materials.set(ctx, material);
  }
  let forest = forests.get(parent);
  if (!forest) {
    forest = new Map();
    forests.set(parent, forest);
  }
  const batch = forest.get(kind);
  if (batch) {
    batch.push(p);
    return;
  }
  const placements = [p];
  forest.set(kind, placements);
  queueMicrotask(() => {
    forest.delete(kind);
    if (parent.parent) mountTreeBatch(parent, kind, height, placements, material, ctx);
  });
}
