/** 물가 생물과 낚시 도구. 파일 하나에 부위별로 담고 정점 색으로 칠한다. 원점은 관절에 둔다. */
import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, type MeshStandardMaterialParameters } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { WORLD_FISH_SPECS, type WorldFishId } from "../../shared/world-fish-catalog.js";
import { markSharedGeometry } from "./instanced-buckets.js";
import { loadNavalModel } from "./regions/naval-base/load-model.js";
import { acquireWildlifeAtlas } from "./storybook.js";
import { worldAsset } from "../world-assets.js";

type SwimmingFish = Exclude<WorldFishId, "moon_jelly" | "star_shell" | "message_bottle">;

export type BrookLifePart =
  | "duck-body" | "duck-head" | "duckling-body" | "duckling-head" | "bird-body" | "bird-wing"
  | "gull-perched" | "gull-flight" | "gull-left" | "gull-right"
  | `fish-${SwimmingFish}` | `tail-${SwimmingFish}`
  | "jelly-bell" | "jelly-core" | "jelly-tentacle" | "star-shell" | "bottle-glass" | "bottle-cargo"
  | "rod-grip" | "rod-lower" | "rod-mid" | "rod-top" | "rod-mini" | "rod-eye" | "bobber" | "bobber-pin"
  | "ice-water" | "ice-rim";

const regionalParts = new Set(WORLD_FISH_SPECS.flatMap(({ id, region }) => region ? [`fish-${id}`, `tail-${id}`] : []));
const libraries = new Map<boolean, Promise<Map<string, BufferGeometry>>>();

function loadParts(name: BrookLifePart): Promise<Map<string, BufferGeometry>> {
  const regional = regionalParts.has(name);
  const cached = libraries.get(regional);
  if (cached) return cached;
  const source = regional
    ? loadNavalModel(worldAsset("activities/fishing/reef.glb.gz"))
    : new GLTFLoader().loadAsync(worldAsset("common/brook/brook-life.glb"));
  const model = source.then(({ scene }) => {
    const parts = new Map<string, BufferGeometry>();
    scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      parts.set(node.name, node.geometry as BufferGeometry);
      (node.material as MeshStandardMaterial).dispose();
    });
    return parts;
  }).catch((error: unknown) => {
    libraries.delete(regional);
    throw error;
  });
  libraries.set(regional, model);
  return model;
}

/** 바로 쓸 수 있는 빈 도형을 돌려주고 파일이 오면 그 자리에서 채운다. 부른 쪽이 해제한다. */
export function brookLifeGeometry(part: BrookLifePart, scale = 1): BufferGeometry {
  const geo = markSharedGeometry(new BufferGeometry());
  for (const name of ["position", "normal", "color"]) geo.setAttribute(name, new BufferAttribute(new Float32Array(9), 3));
  let disposed = false;
  geo.addEventListener("dispose", () => { disposed = true; });
  if (typeof window === "undefined") return geo;
  void loadParts(part).then((parts) => {
    if (disposed) return;
    const source = parts.get(part);
    if (!source) throw new Error(`Missing ${part}`);
    // 빈 도형의 GPU 버퍼를 비우고 같은 객체를 다시 쓴다.
    geo.dispose();
    disposed = false;
    geo.copy(source);
    if (scale !== 1) geo.scale(scale, scale, scale);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    markSharedGeometry(geo);
  }).catch((error: unknown) => console.warn(`[the-world] brook-life ${part}`, error));
  return geo;
}

/** 발광도 정점 무늬를 따르게 해 밤에도 비늘과 깃이 한 색으로 뭉개지지 않는다. */
export function createBrookLifeMaterial(parameters: MeshStandardMaterialParameters, pattern?: number): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, ...parameters });
  // 한 장에 깃·날개·비늘 무늬를 네 벌씩 나란히 그렸다. 낚시 도구와 어획물은 정점 색만 쓴다.
  const patterned = pattern !== undefined && typeof document !== "undefined";
  if (patterned) mat.map = acquireWildlifeAtlas(mat);
  mat.customProgramCacheKey = () => patterned ? "the-world-wildlife" : "the-world-brook-life";
  mat.onBeforeCompile = (shader) => {
    if (patterned) {
      shader.uniforms["uPattern"] = { value: pattern % 4 };
      shader.vertexShader = `uniform float uPattern;\n${shader.vertexShader}`.replace(
        "#include <uv_vertex>",
        /* glsl */ `
          #include <uv_vertex>
          #ifdef USE_INSTANCING
            vMapUv.x += 0.25 * float(gl_InstanceID % 4);
          #else
            vMapUv.x += 0.25 * uPattern;
          #endif
        `,
      );
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      "#include <emissivemap_fragment>\n totalEmissiveRadiance *= diffuseColor.rgb;",
    );
  };
  return mat;
}
