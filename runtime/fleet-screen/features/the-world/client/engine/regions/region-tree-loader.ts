import { BufferGeometry, Color, InstancedMesh, Mesh, Object3D, Scene, type Group, type MeshStandardMaterial } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { markSharedGeometry } from "../instanced-buckets.js";
import type { RegionStageContext } from "./region-contract.js";
import { worldAssets } from "../../world-assets.js";
import { applySpraysAtlas } from "../storybook.js";

type TreeId =
  | `forest-${"broad" | "conifer"}-${"giant" | "young" | "far"}`
  | "forest-tower" | "forest-fallen-giant"
  | `maple-far-${"a" | "b"}`
  | `wetland-willow-${"near" | "far"}`
  | `alpine-spruce-${"a" | "b" | "far"}`;

interface TreeParts {
  readonly trunk: BufferGeometry;
  readonly crown?: BufferGeometry | undefined;
  readonly nearCrown?: BufferGeometry | undefined;
  readonly alpineBroadCrown?: BufferGeometry | undefined;
}

const urls = worldAssets("regions/trees/region-tree-");
const loader = new GLTFLoader();
const cache = new Map<TreeId, TreeParts | Promise<TreeParts | null>>();

// 탑의 원경 수관, 양쪽에서 보이는 덩굴, 근경 잎가지 순서다.
// 두 거리는 같은 정점과 인덱스 버퍼를 쓰고, 근경만 두 번째 UV로 잎 그림을 읽는다.
function towerLeaves(crown: BufferGeometry): BufferGeometry | undefined {
  const atlas = crown.getAttribute("uv1");
  if (!atlas) return undefined;
  crown.deleteAttribute("uv1");
  const near = new BufferGeometry().setIndex(crown.index);
  near.attributes = { ...crown.attributes, uv: atlas };
  const { nearIndexStart, farIndexCount, sprays } = crown.userData;
  if (sprays && crown.index && typeof nearIndexStart === "number" && typeof farIndexCount === "number") {
    crown.setDrawRange(0, farIndexCount);
    near.setDrawRange(nearIndexStart, crown.index.count - nearIndexStart);
    near.userData["sprays"] = true;
  } else {
    near.userData["storybook"] = true;
  }
  return markSharedGeometry(near);
}

// Blender에서 원점과 변환을 적용한 Trunk와 선택적 Crown을 읽는다. 고산의 둥근 전나무만 별도 CrownB를 쓴다.
function loadTree(id: TreeId): TreeParts | Promise<TreeParts | null> {
  const cached = cache.get(id);
  if (cached) return cached;
  const url = urls[`${id}.glb`];
  if (!url) throw new Error(`Missing region tree: ${id}`);
  const result = loader.loadAsync(url).then(({ scene }) => {
    const trunk = scene.getObjectByName("Trunk");
    const crown = scene.getObjectByName("Crown");
    if (!(trunk instanceof Mesh)) throw new Error(`Missing Trunk in ${id}`);
    const broad = id.startsWith("alpine-spruce-") ? scene.getObjectByName("CrownB") : undefined;
    const parts: TreeParts = {
      trunk: markSharedGeometry(trunk.geometry),
      alpineBroadCrown: broad instanceof Mesh ? markSharedGeometry(broad.geometry) : undefined,
      crown: crown instanceof Mesh ? markSharedGeometry(crown.geometry) : undefined,
      nearCrown: id === "forest-tower" && crown instanceof Mesh ? towerLeaves(crown.geometry) : undefined,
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

/** 지역이 따로 읽는 모델도 근경을 켜기 전의 셰이더 컴파일이 기다리게 한다. */
export function trackMount(root: Group, task: Promise<void>): void {
  const pending = pendingMounts.get(root) ?? [];
  pendingMounts.set(root, pending);
  pending.push(task);
}

// 월드가 해제된 뒤에 비동기 결과가 붙지 않게 한다.
export function withTree(root: Group, id: TreeId, mount: (parts: TreeParts) => void): void {
  const tree = loadTree(id);
  if (!(tree instanceof Promise)) {
    mount(tree);
    return;
  }
  trackMount(root, tree.then((parts) => {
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
  return { bark, crown: treeCrown(ctx) };
}

/** 고산 근경은 가느다란 잎 무리와 불투명한 가지·눈을 한 장의 그림에 나눠 담는다. */
export function treeCrown(ctx: RegionStageContext, spruceSprays = false) {
  const source = ctx.materials.crown;
  const crown = source.clone();
  crown.userData = {};
  // 고산의 상설 눈은 날씨와 무관하게 모델의 밝은 정점에 칠해져 있다.
  const alpine = ctx.placement.id === "alpine";
  // 눈과 전나무 잎의 경계는 모델의 닫힌 면과 정점색이 정한다. 잎의 요철은 눈에 새기지 않는다.
  if (alpine) crown.bumpMap = null;
  if (spruceSprays) applySpraysAtlas(crown);
  crown.customProgramCacheKey = () => source.customProgramCacheKey()
    + (spruceSprays ? "-spruce-sprays" : alpine ? "-spruce-v4" : "-region");
  crown.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    if (spruceSprays) {
      // 잎 뒷면을 바라봐도 바깥을 향해 구운 법선을 쓴다.
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <normal_fragment_begin>", "#include <normal_fragment_begin>\n  normal = normalize(vNormal);");
    } else if (alpine) {
      // 가지 방향을 따라 칠한 짧은 붓결. 눈에는 넓고 옅은 명도 차이만 남긴다.
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <map_fragment>",
        `float firSnow = step(0.3, vColor.r);
         vec2 brushUv = vMapUv * mix(vec2(1.12, 0.45), vec2(0.34, 0.52), firSnow);
         float brush = texture2D(map, brushUv).g - 0.62;
         diffuseColor.rgb *= 1.0 + brush * mix(0.78, 0.16, firSnow);`,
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
  return crown;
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
