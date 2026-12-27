import { Color, InstancedMesh, Mesh, Object3D, Scene, type BufferGeometry, type Group, type MeshStandardMaterial } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { markSharedGeometry } from "../instanced-buckets.js";
import type { RegionStageContext } from "./region-contract.js";

type TreeId =
  | `forest-${"broad" | "conifer"}-${"giant" | "young" | "far"}`
  | "forest-tower" | "forest-fallen-giant"
  | `maple-${"near" | "far"}`
  | `wetland-willow-${"near" | "far"}`
  | `alpine-spruce-${"a" | "b" | "far"}`
  | "canyon-dead";

interface TreeParts {
  readonly trunk: BufferGeometry;
  readonly crown?: BufferGeometry | undefined;
}

const urls = import.meta.glob<string>("../../assets/models/regions/region-tree-*.glb", {
  eager: true, query: "?url", import: "default",
});
const loader = new GLTFLoader();
const cache = new Map<TreeId, TreeParts | Promise<TreeParts | null>>();

// Blender에서 원점과 변환을 적용한 단일 Trunk와 선택적 Crown만 내보낸다.
function loadTree(id: TreeId): TreeParts | Promise<TreeParts | null> {
  const cached = cache.get(id);
  if (cached) return cached;
  const url = urls[`../../assets/models/regions/region-tree-${id}.glb`];
  if (!url) throw new Error(`Missing region tree: ${id}`);
  const result = loader.loadAsync(url).then(({ scene }) => {
    const trunk = scene.getObjectByName("Trunk");
    const crown = scene.getObjectByName("Crown");
    if (!(trunk instanceof Mesh)) throw new Error(`Missing Trunk in ${id}`);
    const parts: TreeParts = {
      trunk: markSharedGeometry(trunk.geometry),
      crown: crown instanceof Mesh ? markSharedGeometry(crown.geometry) : undefined,
    };
    cache.set(id, parts);
    return parts;
  }).catch((error: unknown) => {
    cache.delete(id);
    console.warn(`[the-world] Failed to load region tree ${id}`, error);
    return null;
  });
  cache.set(id, result);
  return result;
}

// 원경을 만들 때 근경도 미리 읽어 첫 접근의 셰이더 컴파일에 포함한다.
export function preloadTrees(...ids: TreeId[]): void {
  for (const id of ids) void loadTree(id);
}

// 협곡의 장식처럼 하위 그룹에 심은 나무도 첫 셰이더 컴파일에 포함한다.
const pendingMounts = new WeakMap<Object3D, Promise<void>[]>();

export function pendingTreeMounts(root: Group): Promise<void>[] {
  const mounts: Promise<void>[] = [];
  root.traverse((child) => {
    const pending = pendingMounts.get(child);
    if (pending) mounts.push(...pending);
  });
  return mounts;
}

// 월드가 해제된 뒤에 비동기 결과가 붙지 않게 한다.
export function withTree(root: Group, id: TreeId, mount: (parts: TreeParts) => void): void {
  const tree = loadTree(id);
  if (!(tree instanceof Promise)) {
    mount(tree);
    return;
  }
  const pending = pendingMounts.get(root) ?? [];
  pendingMounts.set(root, pending);
  pending.push(tree.then((parts) => {
    if (!parts) return;
    let parent: Object3D | null = root;
    while (parent && !(parent instanceof Scene)) parent = parent.parent;
    if (parent) mount(parts);
  }));
}

export function treeMaterials(ctx: RegionStageContext) {
  const bark = ctx.materials.treeBark.clone();
  bark.userData = {};
  bark.color.setHex(0xffffff);
  const source = ctx.materials.crown;
  const crown = source.clone();
  crown.userData = {};
  // 고산의 상설 눈은 날씨와 무관하게 모델의 밝은 정점에 칠해져 있다.
  const alpine = ctx.placement.id === "alpine";
  crown.customProgramCacheKey = () => source.customProgramCacheKey() + (alpine ? "-spruce" : "-region");
  crown.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    if (alpine) {
      // 눈이 쌓인 가지에는 잎 무늬가 비치지 않게 한다.
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <map_fragment>",
        `#include <map_fragment>
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), 0.88 * smoothstep(0.25, 0.65, vColor.r));`,
      );
    }
    // 잎을 통과한 따뜻한 반사광. 밤과 적설은 기존 수관 셰이더를 따른다.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>
       float bounce = mix(0.26, 0.035, smoothstep(-0.55, 0.6, vFoliageNormalY));
       totalEmissiveRadiance += diffuseColor.rgb * vec3(1.12, 1.0, 0.77) * bounce * (1.0 - 0.72 * uNight);
       ${alpine ? "totalEmissiveRadiance += vec3(0.10, 0.17, 0.26) * uNight * smoothstep(0.14, 0.75, vColor.r);" : ""}`,
    );
  };
  return { bark, crown };
}

interface TreePlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly scale: number;
  readonly color?: number;
}

export function plantTrees(
  root: Group, id: TreeId, materials: ReturnType<typeof treeMaterials>,
  trees: readonly TreePlacement[], shadow: boolean,
): void {
  if (!trees.length) return;
  withTree(root, id, ({ trunk, crown }) => {
    const pose = new Object3D();
    const tint = new Color();
    function add(geometry: BufferGeometry, material: MeshStandardMaterial): void {
      const mesh = new InstancedMesh(geometry, material, trees.length);
      trees.forEach(({ x, y, z, yaw, scale, color }, i) => {
        pose.position.set(x, y, z);
        pose.rotation.y = yaw;
        pose.scale.setScalar(scale);
        pose.updateMatrix();
        mesh.setMatrixAt(i, pose.matrix);
        if (geometry === crown && color !== undefined) mesh.setColorAt(i, tint.setHex(color));
      });
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      root.add(mesh);
    }
    add(trunk, materials.bark);
    if (crown) add(crown, materials.crown);
  });
}
