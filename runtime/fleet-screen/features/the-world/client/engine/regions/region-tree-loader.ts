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
  crown.customProgramCacheKey = () => source.customProgramCacheKey() + (alpine ? "-spruce-v2" : "-region");
  crown.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    if (alpine) {
      // 근경 전나무는 UV에 결을 적어 둔다. u 4~5는 바늘잎, 6~7은 눈이고 소수부가 가장자리까지의 정도, v는 가지를 따라 잰 거리(m)다.
      // 잎 그림의 반복 배율이 곱해지지 않은 원래 UV를 따로 넘긴다.
      shader.vertexShader = "varying vec2 vFirUv;\n" + shader.vertexShader.replace("#include <uv_vertex>", "#include <uv_vertex>\n vFirUv = uv;");
      shader.fragmentShader = `
        varying vec2 vFirUv;
        float firHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float firNoise(vec3 p) {
          vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(firHash(i), firHash(i + vec3(1, 0, 0)), f.x), mix(firHash(i + vec3(0, 1, 0)), firHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(firHash(i + vec3(0, 0, 1)), firHash(i + vec3(1, 0, 1)), f.x), mix(firHash(i + vec3(0, 1, 1)), firHash(i + 1.0), f.x), f.y), f.z);
        }
      ` + shader.fragmentShader.replace(
        "#include <map_fragment>",
        `#include <map_fragment>
         if (vFirUv.x > 5.95) {
           // 눈 가장자리는 알갱이로 부서지고, 등에는 얕은 골과 결이 진다.
           float rim = (vFirUv.x - 6.0) / 0.9;
           float lump = firNoise(vFoliageWorldPos * 7.0);
           float grain = firNoise(vFoliageWorldPos * 31.0);
           float near = 1.0 - smoothstep(0.25, 0.9, fwidth(vFoliageWorldPos.y) * 31.0 + fwidth(vFoliageWorldPos.x) * 31.0);
           if (rim > 0.70 + 0.34 * mix(0.6, lump * 0.6 + grain * 0.4, near)) discard;
           diffuseColor.rgb = mix(vec3(0.70, 0.81, 0.95), vec3(1.0), smoothstep(0.18, 0.72, lump * 0.62 + grain * 0.38 * near + 0.19 * (1.0 - near)));
           diffuseColor.rgb *= mix(vec3(1.0), vec3(0.84, 0.91, 0.99), smoothstep(0.45, 1.0, rim));
         } else if (vFirUv.x > 3.95) {
           // 가운데 줄기에서 앞쪽으로 비스듬히 뻗는 바늘잎. 가장자리는 바늘 끝을 따라 갈라진다.
           float side = (vFirUv.x - 4.0) / 0.9;
           float phase = vFirUv.y * 38.0 - side * 1.9 + firNoise(vFoliageWorldPos * 5.0) * 1.3;
           float width = fwidth(phase);
           float needle = 1.0 - abs(fract(phase) * 2.0 - 1.0);
           float near = 1.0 - smoothstep(0.3, 0.85, width);
           if (near > 0.05 && side > 1.02 - 0.46 * near * (1.0 - needle)) discard;
           diffuseColor.rgb = diffuse * mix(1.0, mix(0.62, 1.34, needle), near) * mix(0.86, 1.12, side);
         } else {
           // 눈이 쌓인 가지에는 잎 무늬가 비치지 않게 한다.
           diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), 0.88 * smoothstep(0.25, 0.65, vColor.r));
         }`,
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
