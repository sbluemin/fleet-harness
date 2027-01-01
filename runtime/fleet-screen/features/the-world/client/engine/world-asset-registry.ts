import {
  AnimationClip,
  AnimationMixer,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Euler,
  FileLoader,
  Group,
  InstancedMesh,
  LoaderUtils,
  Material,
  Matrix3,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  Scene,
  Texture,
  Vector3,
} from "three";
import { type GLTF, GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/examples/jsm/utils/SkeletonUtils.js";

import { disposeObjectTree as disposeNonSharedTree, markSharedGeometry, markSharedMaterial } from "./instanced-buckets.js";
import {
  applyPainterlyClothShader,
  buildMarketAwningGeometry,
  ensurePlanarClothAttributes,
  takePaintedGeometry,
} from "./world-prop-geometry.js";
import { keepLeafNormals } from "./regions/naval-base/garden/leaf-normals.js";
import { applySpraysAtlas, applyStorybookAtlas } from "./storybook.js";
import { worldAssets } from "../world-assets.js";

/**
 * Blender `.glb` 드롭인 3D 에셋 레지스트리 (인스탠싱 · 지붕 틴팅 · 야간 창문 발광 · 지오메트리 추출).
 *
 * `fleet-screen/assets/world/common/<slot>.glb` 경로에 파일을 넣어두면
 * Vite가 빌드/서빙 시 자동으로 URL을 매핑하고, `GLTFLoader`로 1회 로드한 뒤
 * 각 구조물·나무·잔디·구역 건물의 프로시저럴 폴백을 자동으로 대체한다.
 *
 * 머티리얼/노드 규약:
 * - `RoofTint*`: 밝은 중립 베이스 → `roofTintHex` / `colorTintHex`로 런타임 사령관 톤 틴팅
 * - `WindowGlow*`: `setNightFactor(nightFactor)` 호출 시 야간 호박색 발광 자동 동기화
 * - `BladePivot` / `blade_pivot`: 풍차 회전 날개 피벗 노드 자동 탐지
 */

export type WorldModelSlot =
  | "guild-hall"
  | "windmill"
  | "well"
  | "signpost"
  | "bridge"
  | "pavilion"
  | "lighthouse"
  | "cottage"
  | "tree-oak"
  | "tree-pine"
  | "tree-blossom"
  | "tree-maple"
  | "tree-snow-pine"
  | "bush"
  | "bench"
  | "streetlamp"
  | "quest-board"
  | "fishing-dock"
  | "district-tier0"
  | "district-tier1"
  | "district-tier1-b"
  | "district-tier1-c"
  | "district-tier2"
  | "district-tier2-b"
  | "district-tier2-c"
  | "district-tier3"
  | "district-tier3-b"
  | "district-tier3-c"
  | "district-tier4"
  | "district-tier4-b"
  | "district-tier4-c"
  | "district-tier5"
  | "district-tier5-b"
  | "district-tier5-c"
  | "village-gate-wood"
  | "village-gate-stone"
  | "village-signpost"
  | "village-wall"
  | "village-post"
  | "village-crown"
  | "village-fence"
  | "village-flag"
  | "village-medallion"
  | "village-yard"
  | "village-woodpile"
  | "village-garden"
  | "village-bed"
  | "village-lantern"
  | "village-tuft"
  | "village-ivy"
  | "river-rock"
  | "reeds"
  | "lilypad"
  | "butterfly"
  | "koi-fish"
  | "lantern-arch"
  | "trophy-statue"
  | "parade-bell"
  | "mailbox"
  | "supply-crate"
  | "starlight-pond-rim"
  | "campfire"
  | "plaza-pergola"
  | "road-milestone"
  | "tree-birch"
  | "tree-cypress"
  | "mossy-boulder"
  | "wildflower-cluster"
  | "tree-willow"
  | "foothill-crag"
  | "ruin-arch"
  | "fallen-log"
  | "fern-cluster"
  | "hay-bale";

export interface WorldModelInstance {
  readonly root: Group;
  readonly anchors: Readonly<Record<string, Vector3>>;
  readonly bladePivot: Object3D | null;
  readonly mixer: AnimationMixer | null;
}

export interface InstancedSlotTransform {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotationY?: number | undefined;
  /** 모델의 +Z 끝을 아래로 숙이는 각. */
  readonly pitch?: number | undefined;
  readonly scale?: number | undefined;
  readonly scaleX?: number | undefined;
  readonly scaleY?: number | undefined;
  readonly scaleZ?: number | undefined;
  /** `RoofTint` 서브메시에 per-instance `setColorAt` 틴팅을 적용할 색상(선택). */
  readonly roofTintHex?: number | undefined;
  /** 건물 재질의 회벽·석재(목재 정문은 지붕)에 곱할 per-instance 색상(선택). */
  readonly wallTintHex?: number | undefined;
  /** 레이캐스트 식별용 인스턴스 메타데이터(`districtId`/`theaterId` 등, 선택). */
  readonly userData?: Record<string, unknown> | undefined;
}

export interface MountSlotOptions {
  readonly slot: WorldModelSlot;
  readonly container: Group;
  readonly mountFallback: (parent: Group) => void;
  readonly targetHeight?: number | undefined;
  readonly scale?: number | undefined;
  /** `RoofTint` 머티리얼에 적용할 사령관 톤 색상(선택). */
  readonly roofTintHex?: number | undefined;
  readonly castShadow?: boolean | undefined;
  readonly receiveShadow?: boolean | undefined;
  /** `true`면 첫 장면 열기 전 준비 대상(가까운 건물·광장 핵심 랜드마크)으로 우선 로드·집계한다. */
  readonly requiredForInitialReveal?: boolean | undefined;
  readonly onMounted?: ((instance: WorldModelInstance) => void) | undefined;
  readonly onUnavailable?: (() => void) | undefined;
}

export interface MountInstancedSlotOptions {
  readonly slot: WorldModelSlot;
  readonly container: Group;
  readonly transforms: readonly InstancedSlotTransform[];
  readonly mountFallback?: ((parent: Group) => void) | undefined;
  readonly targetHeight?: number | undefined;
  readonly scale?: number | undefined;
  /** `true`면 원점 정규화(`-boundsCenterX, -boundsMinY, -boundsCenterZ`)를 생략해 모델 원점을 그대로 유지한다. */
  readonly preserveOrigin?: boolean | undefined;
  /** 전체 인스턴스 공통 `RoofTint` 색상(개별 `transform.roofTintHex`가 우선). */
  readonly colorTintHex?: number | undefined;
  readonly castShadow?: boolean | undefined;
  readonly receiveShadow?: boolean | undefined;
  /** 지정 시 인스턴스들을 지정 격자 크기(m)의 공간 청크별 `InstancedMesh`로 분할해 프러스텀·거리 LOD 컬링을 활성화한다. */
  readonly chunkSize?: number | undefined;
  /** `true`면 첫 장면 열기 전 준비 대상(가까운 건물·광장 시설)으로 우선 로드·집계한다. */
  readonly requiredForInitialReveal?: boolean | undefined;
  readonly onMounted?: ((meshes: readonly InstancedMesh[]) => void) | undefined;
}

export type InstancedSlotPrewarm = Pick<MountInstancedSlotOptions, "slot" | "castShadow" | "receiveShadow"> & {
  /** 배치가 `roofTintHex`를 주는 슬롯이면 `true`. */
  readonly roofTinted: boolean;
};

export interface LoadSlotGeometryOptions {
  readonly targetHeight?: number | undefined;
  readonly scale?: number | undefined;
}

export interface WorldAssetRegistry {
  hasCustomModel(slot: WorldModelSlot): boolean;
  /**
   * 단일 슬롯에 커스텀 `.glb`가 존재하면 `container` 내부를 자동으로 교체한다.
   * 로드 전에는 `mountFallback()`이 즉시 표시되므로 빈 화면이 생기지 않는다.
   */
  mountSlot(options: MountSlotOptions): void;
  /**
   * 다수 인스턴스(나무·관목·사령관 구역 건물 등)를 GLB 서브메시별 `InstancedMesh`로 배칭해
   * 수십~수백 개 배치에도 Draw Call을 극소화한다.
   */
  mountInstancedSlot(options: MountInstancedSlotOptions): void;
  /**
   * 단일/다중 서브메시 GLB에서 정규화된 `BufferGeometry`(`aBladeH` 포함)를
   * 추출해 기존 바람 셰이더 `InstancedMesh`에 바로 꽂을 수 있게 반환한다.
   */
  loadSlotGeometry(slot: WorldModelSlot, options?: LoadSlotGeometryOptions): Promise<BufferGeometry | null>;
  /** `loadSlotGeometry` 별칭. */
  loadFirstMeshGeometry(slot: WorldModelSlot, options?: LoadSlotGeometryOptions): Promise<BufferGeometry | null>;
  /** 로드된 모든 GLB의 `WindowGlow` 머티리얼 야간 발광 강도를 동기화한다. */
  setNightFactor(nightFactor: number): void;
  /** 눈 날씨 강도(`0..1`)를 GLB 지붕·수관/상단 서리 셰이더에 동기화한다. */
  setSnowFactor(snowFactor: number): void;
  /** 향후 동적으로 마운트될 수 있는 GLB 슬롯의 템플릿·셰이더를 백그라운드로 사전 예열한다. */
  prewarmSlots(slots: readonly WorldModelSlot[]): void;
  /** 나중에 배치될 수 있는 인스턴스 슬롯을 한 번에 하나씩 받아 컴파일해, 다음 배치가 같은 프레임에 보이게 한다. */
  prewarmInstancedSlots(mounts: readonly InstancedSlotPrewarm[]): Promise<void>;
  /** 초기 1차 가시 셰이더 부트가 끝나면 대기 중인 GLB 컴파일·마운트 큐를 즉시 개방한다. */
  notifyBootReady(): void;
  /** 첫 장면 열기 전 필수(`requiredForInitialReveal`) 가까운 건물·광장 에셋이 모두 마운트될 때까지 대기한다. */
  waitForInitialAssets(
    onProgress?: ((done: number, total: number) => void) | undefined,
    timeoutMs?: number | undefined,
  ): Promise<void>;
  update(dt: number): void;
  clearActiveMixers(): void;
  dispose(): void;
}

const DISCOVERED_URLS = { ...worldAssets("common/"), ...worldAssets("pickups/") };

const SLOT_URL_MAP = new Map<WorldModelSlot, string>();
for (const [filepath, url] of Object.entries(DISCOVERED_URLS)) {
  const filename = filepath.split("/").pop() ?? "";
  const stem = filename.replace(/\.glb$/iu, "") as WorldModelSlot;
  if (stem && typeof url === "string") {
    SLOT_URL_MAP.set(stem, url);
  }
}

interface TemplateSubMesh {
  readonly geometry: BufferGeometry;
  readonly material: Material;
  /** 바닥 min.y=0, 수평 중심 (0,0) 정규화 전 템플릿 루트 기준 로컬 행렬. */
  readonly localMatrix: Matrix4;
  readonly isRoofTint: boolean;
}

interface LoadedTemplate {
  readonly scene: Object3D;
  readonly animations: readonly AnimationClip[];
  readonly boundsMinY: number;
  readonly boundsCenterX: number;
  readonly boundsCenterZ: number;
  readonly boundsHeight: number;
  readonly subMeshes: readonly TemplateSubMesh[];
}

function isCitadelDistrictSlot(slot: WorldModelSlot): boolean {
  return (
    slot === "district-tier4"
    || slot === "district-tier4-b"
    || slot === "district-tier4-c"
    || slot === "district-tier5"
    || slot === "district-tier5-b"
    || slot === "district-tier5-c"
  );
}

function isAwningDistrictSlot(slot: WorldModelSlot): boolean {
  return slot === "district-tier1" || slot === "district-tier1-b" || slot === "district-tier1-c";
}

type RoofShaderStyle = "std" | "tile" | "awning";

function resolveRoofShaderStyle(slot: WorldModelSlot): RoofShaderStyle {
  if (
    isCitadelDistrictSlot(slot)
    || slot.startsWith("district-tier2") || slot.startsWith("district-tier3")
    || slot === "guild-hall" || slot === "windmill" || slot === "pavilion" || slot === "lighthouse"
  ) return "tile";
  if (isAwningDistrictSlot(slot)) return "awning";
  return "std";
}

function isRoofTintMaterial(mat: Material | null | undefined): mat is MeshStandardMaterial {
  return Boolean(mat instanceof MeshStandardMaterial && mat.name.toLowerCase().includes("rooftint"));
}

function isRoofSurfaceMaterial(mat: Material | null | undefined, slot?: WorldModelSlot): boolean {
  if (!(mat instanceof MeshStandardMaterial)) return false;
  const lower = mat.name.toLowerCase();
  if (lower.includes("roof")) return true;
  if (slot === "parade-bell" && (lower.includes("crimson") || lower.includes("plaster"))) {
    return true;
  }
  return slot === "mailbox" && lower.includes("crimson");
}

function isPergolaFoliageMaterial(mat: Material | null | undefined, slot?: WorldModelSlot): boolean {
  if (!(mat instanceof MeshStandardMaterial)) return false;
  if (slot !== "plaza-pergola") return false;
  const lower = mat.name.toLowerCase();
  return lower.includes("sage") || lower.includes("vine") || lower.includes("leaf") || lower.includes("foliage");
}

function isAquaticFloraMaterial(mat: Material | null | undefined, slot?: WorldModelSlot): boolean {
  if (!(mat instanceof MeshStandardMaterial)) return false;
  if (slot === "lilypad") return true;
  if (slot === "starlight-pond-rim") {
    const lower = mat.name.toLowerCase();
    return lower.includes("lilypad") || lower.includes("lotus");
  }
  return false;
}

function isWalkableDeckSlot(slot: WorldModelSlot): boolean {
  return slot === "bridge" || slot === "fishing-dock";
}

function isWindowGlowMaterial(mat: Material | null | undefined): boolean {
  if (!(mat instanceof MeshStandardMaterial)) return false;
  const lower = mat.name.toLowerCase();
  return lower.includes("windowglow") || lower.includes("lanternglass");
}

function isBladePivotName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "bladepivot" || lower === "blade_pivot" || lower === "windmill_blades" || lower === "blades";
}

function isContainerAttached(obj: Object3D): boolean {
  let cur: Object3D | null = obj;
  while (cur) {
    if (cur instanceof Scene) return true;
    cur = cur.parent;
  }
  return false;
}

function disposeFullTemplate(obj: Object3D): void {
  const geos = new Set<BufferGeometry>();
  const mats = new Set<Material>();
  const textures = new Set<Texture>();
  obj.traverse((child) => {
    if (child instanceof Mesh) {
      if (child.geometry) geos.add(child.geometry);
      const list = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of list) {
        if (!m) continue;
        mats.add(m);
        for (const value of Object.values(m)) {
          if (value instanceof Texture && !(m.userData["storybook"] === true && value === m.map)) textures.add(value);
        }
      }
    }
  });
  for (const t of textures) t.dispose();
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose();
}

function applyWindowGlowState(mat: MeshStandardMaterial, nightFactor: number): void {
  const duskLift = Math.max(0, Math.min(1, (nightFactor - 0.08) / 0.78));
  const smoothGlow = duskLift * duskLift * (3 - 2 * duskLift);
  mat.emissive.setHex(0xffbe3b);
  mat.emissiveIntensity = 0.12 + smoothGlow * 2.05;
}

const GLB_WORLD_NOISE_GLSL = /* glsl */ `
varying vec3 vWorldPosDetail;
varying vec3 vWorldNormDetail;
float twHash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}
float twValueNoise3D(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = twHash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = twHash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = twHash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = twHash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = twHash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = twHash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = twHash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = twHash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}
`;

const GLB_WORLD_VERTEX_COMMON = /* glsl */ `
#include <common>
varying vec3 vWorldPosDetail;
varying vec3 vWorldNormDetail;
mat3 twGlbNormalMat3(mat3 m) {
  mat3 cof = mat3(
    cross(m[1], m[2]),
    cross(m[2], m[0]),
    cross(m[0], m[1])
  );
  return dot(m[0], cof[0]) < 0.0 ? -cof : cof;
}
`;

const GLB_WORLD_VERTEX_INJECT = /* glsl */ `
#include <begin_vertex>
{
  vec4 wpDetail = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    wpDetail = instanceMatrix * wpDetail;
    mat3 wnMat = mat3( modelMatrix ) * mat3( instanceMatrix );
  #else
    mat3 wnMat = mat3( modelMatrix );
  #endif
  wpDetail = modelMatrix * wpDetail;
  vWorldPosDetail = wpDetail.xyz;
  vWorldNormDetail = normalize( twGlbNormalMat3( wnMat ) * objectNormal );
}
`;

interface GlbWeatherUniforms {
  readonly uNight: { value: number };
  readonly uSnow: { value: number };
}

/**
 * 회화풍 자연물 소품(이끼 바위·전경 들꽃) 전용 무광 수채화 셰이더.
 * 높은 거칠기(`roughness = 0.93`)로 번들거림을 차단하고, `aSway` 속성으로 들꽃만 잔잔하게 흔들며
 * 야간(`uNight`)에는 들꽃 꽃잎·잎을 달빛 파스텔 톤으로 은은하게 감광한다.
 * 이끼 바위(`aSway = 0`)와 단일 WebGL 프로그램(`the-world-glb-organic-prop-v2`)을 공유한다.
 */
function applyOrganicPropShader(
  mat: MeshStandardMaterial,
  timeUniform: { value: number },
  weather: GlbWeatherUniforms,
): void {
  mat.customProgramCacheKey = () => "the-world-glb-organic-prop-v4";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uOrganicTime"] = timeUniform;
    shader.uniforms["uNight"] = weather.uNight;
    shader.uniforms["uSnow"] = weather.uSnow;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        attribute float aSway;
        uniform float uOrganicTime;
        varying vec3 vWorldPosDetail;
        varying vec3 vWorldNormDetail;
        varying float vOrganicSway;
        mat3 twOrgNormalMat3(mat3 m) {
          mat3 cof = mat3(
            cross(m[1], m[2]),
            cross(m[2], m[0]),
            cross(m[0], m[1])
          );
          return dot(m[0], cof[0]) < 0.0 ? -cof : cof;
        }
        `,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vOrganicSway = aSway;
        if (aSway > 0.001) {
          vec3 propOrigin = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
          #ifdef USE_INSTANCING
            vec4 instO = modelMatrix * vec4(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2], 1.0);
            propOrigin = instO.xyz;
          #endif
          float breeze = sin(uOrganicTime * 1.85 + propOrigin.x * 0.48 + propOrigin.z * 0.37) * 0.026 * aSway;
          float crossBreeze = cos(uOrganicTime * 1.42 + propOrigin.z * 0.52 - propOrigin.x * 0.29) * 0.014 * aSway;
          transformed.x += breeze;
          transformed.z += crossBreeze;
        }
        {
          vec4 wpDetail = vec4( transformed, 1.0 );
          #ifdef USE_INSTANCING
            wpDetail = instanceMatrix * wpDetail;
            mat3 wnMat = mat3( modelMatrix ) * mat3( instanceMatrix );
          #else
            mat3 wnMat = mat3( modelMatrix );
          #endif
          wpDetail = modelMatrix * wpDetail;
          vWorldPosDetail = wpDetail.xyz;
          vWorldNormDetail = normalize( twOrgNormalMat3( wnMat ) * objectNormal );
        }
        `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uNight;\nuniform float uSnow;\nvarying float vOrganicSway;\n${GLB_WORLD_NOISE_GLSL}`)
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 wn = normalize(vWorldNormDetail);
          float nCoarse = twValueNoise3D(vWorldPosDetail * 2.6);
          float nFine = twValueNoise3D(vWorldPosDetail * 8.2);
          float wash = (nCoarse * 0.68 + nFine * 0.32 - 0.5) * 0.105;
          vec3 hemiTint = mix(vec3(0.90, 0.92, 0.96), vec3(1.04, 1.03, 0.99), smoothstep(-0.35, 0.78, wn.y));
          diffuseColor.rgb *= hemiTint * (1.0 + wash);
          // 야간 3D 들꽃 감광: 흰/노란 꽃잎이 과명도로 튀거나 어두운 덩어리로 죽지 않도록 달빛 파스텔 톤으로 은은하게 가라앉힘
          float plantMask = smoothstep(0.04, 0.45, vOrganicSway);
          if (uNight > 0.005 && plantMask > 0.005) {
            vec3 moonTint = vec3(0.34, 0.44, 0.64);
            float dimWeight = uNight * mix(0.42, 0.68, smoothstep(0.35, 0.95, vOrganicSway));
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * moonTint, dimWeight * plantMask);
          }
          // 눈 날씨 이끼 바위 상단 적설 및 들꽃·고사리·갈대 겨울 설경 커버리지 강화 (uSnow=0 완전 불변)
          if (uSnow > 0.005) {
            vec3 snowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.74, 0.83, 0.94), uNight);
            float rockCap = smoothstep(0.34, 0.76, wn.y) * (0.82 + 0.18 * nCoarse);
            vec3 rockWinter = mix(diffuseColor.rgb, snowCol, rockCap * uSnow * 0.84);

            float pLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 winterPlantTone = mix(
              diffuseColor.rgb,
              vec3(pLuma) * mix(vec3(0.90, 0.94, 0.97), vec3(0.70, 0.79, 0.91), uNight),
              0.78
            );
            vec3 cooledPlant = mix(diffuseColor.rgb, winterPlantTone, uSnow * 0.94);
            float topFrost = smoothstep(0.08, 0.72, wn.y) * (0.44 + 0.14 * nCoarse);
            float tipFrost = smoothstep(0.22, 0.92, vOrganicSway) * (0.34 + 0.14 * nCoarse);
            vec3 plantWinter = mix(cooledPlant, snowCol, clamp((0.36 + topFrost + tipFrost) * uSnow, 0.0, 0.90));

            diffuseColor.rgb = mix(rockWinter, plantWinter, plantMask);
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}

/**
 * GLB 정적 무광(벽체·석재·목재) 머티리얼에 UV 없이 동작하는 월드 좌표 미세 질감·음영을 주입한다.
 * 드로우콜 추가 없이 단색 플라스틱 느낌을 없애고 동화풍 회반죽·석조 입체감을 살린다.
 */
function applyMatteSurfaceShader(
  mat: MeshStandardMaterial,
  weather: GlbWeatherUniforms,
  opts: {
    readonly cacheKey: string;
    readonly snowStrength: number;
    readonly trophyPedestalUplight?: boolean | undefined;
    readonly deckEdgeFrost?: boolean | undefined;
  } = {
    cacheKey: "the-world-glb-matte-surface-v3",
    snowStrength: 0.74,
  },
): void {
  const enableUplight = opts.trophyPedestalUplight === true;
  const enableDeckEdgeFrost = opts.deckEdgeFrost === true;
  const needsLocalPos = enableUplight || enableDeckEdgeFrost;
  mat.customProgramCacheKey = () => opts.cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = weather.uNight;
    shader.uniforms["uSnow"] = weather.uSnow;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        needsLocalPos
          ? `${GLB_WORLD_VERTEX_COMMON}\nvarying vec3 vMatteLocalPos;`
          : GLB_WORLD_VERTEX_COMMON,
      )
      .replace(
        "#include <begin_vertex>",
        needsLocalPos
          ? `${GLB_WORLD_VERTEX_INJECT}\nvMatteLocalPos = transformed;`
          : GLB_WORLD_VERTEX_INJECT,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\nuniform float uNight;\nuniform float uSnow;\n${needsLocalPos ? "varying vec3 vMatteLocalPos;\n" : ""}${GLB_WORLD_NOISE_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 wn = normalize(vWorldNormDetail);
          float nCoarse = twValueNoise3D(vWorldPosDetail * 2.5);
          float nFine = twValueNoise3D(vWorldPosDetail * 9.2);
          float grain = (nCoarse * 0.65 + nFine * 0.35 - 0.5) * 0.095;
          float wallMask = 1.0 - abs(wn.y);
          float course = (sin(vWorldPosDetail.y * 13.5 + nCoarse * 1.4) * 0.5 + 0.5) * 0.024 * wallMask;
          float hemi = mix(0.91, 1.05, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));
          diffuseColor.rgb *= (1.0 + grain - course) * hemi;
          // 눈 날씨 석조 아치 문 상단·돌담·퍼걸러·목재 다리 난간/가장자리 상향 면 파우더 적설·서리 (uSnow=0 완전 불변)
          if (uSnow > 0.005) {
            float topMask = smoothstep(${enableDeckEdgeFrost ? "0.42" : "0.46"}, ${enableDeckEdgeFrost ? "0.76" : "0.80"}, wn.y);
            float drift = 0.78 + 0.22 * nCoarse;
            float frostHi = smoothstep(0.70, 0.94, wn.y) * 0.08;
            float localSnowStrength = ${opts.snowStrength.toFixed(2)};
            ${enableDeckEdgeFrost ? `
            // 목재 다리 난간 상단(y > 0.92), 교판 좌우 가장자리(|z| > 0.74), 양안 석재 교대(|x| > 2.70)에 은은한 서리·적설 마감
            float edgeDrift = smoothstep(0.72, 1.16, abs(vMatteLocalPos.z) + (nCoarse - 0.5) * 0.24);
            float railTop = smoothstep(0.90, 1.24, vMatteLocalPos.y);
            float approachCap = smoothstep(2.68, 3.42, abs(vMatteLocalPos.x) + (nCoarse - 0.5) * 0.28);
            float deckSnowZone = max(max(edgeDrift * 0.88, railTop), approachCap * 0.94);
            localSnowStrength = mix(${opts.snowStrength.toFixed(2)}, 0.76, deckSnowZone);
            ` : ""}
            float mLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 cooled = mix(diffuseColor.rgb, vec3(mLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), topMask * uSnow * 0.38);
            vec3 frostCol = mix(vec3(0.90, 0.94, 0.98), vec3(0.74, 0.83, 0.94), uNight);
            float snowAmt = clamp((topMask * drift * localSnowStrength + frostHi * (localSnowStrength / 0.74)) * uSnow, 0.0, 0.82);
            diffuseColor.rgb = mix(cooled, frostCol, snowAmt);
          }
        }
        `,
      );
    if (enableUplight) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `
        #include <emissivemap_fragment>
        if (uNight > 0.01) {
          float nightUp = smoothstep(0.14, 0.82, uNight);
          // 받침 하단(원본 GLB y=0.0..1.48)에서 위로 부드럽게 감싸는 저강도 온백 업라이트 반사 (상단 별 과노출·빛기둥 금지)
          float hNorm = clamp((vMatteLocalPos.y - 0.02) / 1.48, 0.0, 1.0);
          float verticalWash = pow(1.0 - hNorm, 2.15) * smoothstep(-0.02, 0.14, vMatteLocalPos.y);
          float azAngle = atan(vMatteLocalPos.z, vMatteLocalPos.x);
          float scallop = 0.78 + 0.22 * cos(azAngle * 4.0 + 3.14159265);
          float graze = 0.52 + 0.48 * smoothstep(0.65, -0.35, normalize(vWorldNormDetail).y);
          float snowSoften = mix(1.0, 0.88, uSnow);
          totalEmissiveRadiance += vec3(1.0, 0.90, 0.74) * (verticalWash * scallop * graze * nightUp * snowSoften * 0.31);
        }
        `,
      );
    }
  };
  mat.needsUpdate = true;
}

/**
 * 수변 식생(수련잎·연꽃·부들/갈대) 전용 계절·야간 조화 셰이더.
 * 맑음·노을·비(uSnow=0) 주간은 원본 색감을 보존하고, 야간 감광 및 눈 날씨 겨울 습지 톤·서리 마감을 적용한다.
 */
function applyAquaticFloraShader(
  mat: MeshStandardMaterial,
  weather: GlbWeatherUniforms,
  opts?: { readonly canopySnow?: boolean | undefined },
): void {
  const isCanopySnow = opts?.canopySnow === true;
  mat.customProgramCacheKey = () => (isCanopySnow ? "the-world-glb-pergola-foliage-v1" : "the-world-glb-aquatic-flora-v1");
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = weather.uNight;
    shader.uniforms["uSnow"] = weather.uSnow;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", GLB_WORLD_VERTEX_COMMON)
      .replace("#include <begin_vertex>", GLB_WORLD_VERTEX_INJECT);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uNight;\nuniform float uSnow;\n${GLB_WORLD_NOISE_GLSL}`)
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 wn = normalize(vWorldNormDetail);
          float nCoarse = twValueNoise3D(vWorldPosDetail * 2.8);
          float nFine = twValueNoise3D(vWorldPosDetail * 8.6);
          float grain = (nCoarse * 0.65 + nFine * 0.35 - 0.5) * 0.090;
          float hemi = mix(0.91, 1.05, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));
          diffuseColor.rgb *= (1.0 + grain) * hemi;
          // 야간 식생 자연 감광 (한여름 형광 초록·분홍으로 들뜨지 않도록 달빛 톤으로 차분히 가라앉힘)
          if (uNight > 0.005) {
            float aLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 moonFlora = mix(vec3(0.10, 0.16, 0.25), diffuseColor.rgb * vec3(0.42, 0.52, 0.72), 0.62) * max(0.55, aLuma * 1.15);
            diffuseColor.rgb = mix(diffuseColor.rgb, moonFlora, uNight * 0.58);
          }
          // 눈 날씨 겨울 식생 톤 보정 및 상단 적설 (uSnow=0 맑음·노을 완전 불변)
          if (uSnow > 0.005) {
            float wLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 winterTint = mix(vec3(0.86, 0.90, 0.94), vec3(0.62, 0.72, 0.85), uNight);
            vec3 winterFlora = mix(diffuseColor.rgb, vec3(wLuma) * winterTint, ${isCanopySnow ? "0.86" : "0.78"});
            float frostMask = clamp(
              smoothstep(${isCanopySnow ? "0.06" : "0.14"}, ${isCanopySnow ? "0.66" : "0.76"}, wn.y) * ${isCanopySnow ? "0.66" : "0.54"}
              + (${isCanopySnow ? "0.30" : "0.24"} + 0.10 * nCoarse),
              0.0,
              ${isCanopySnow ? "0.92" : "0.82"}
            );
            vec3 frostCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.72, 0.82, 0.94), uNight);
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(winterFlora, frostCol, frostMask), uSnow);
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}

/** 건물 표면 종류. 병합할 때 `aSurface.x`에 적어 한 재질이 벽·석재·목재를 구분해 칠한다. */
const SURFACE_PLAIN = 0;
const SURFACE_PLASTER = 1;
const SURFACE_STONE = 2;
const SURFACE_WOOD = 3;
const SURFACE_TINTED_ROOF = 4;
/** 위를 덮는 처마가 없는 표면의 처마 거리. */
const NO_EAVE = 99;

/** Blender에서 원점과 실제 크기를 맞춰 온 마을 담·바닥·소품. 다듬은 돌이 줄눈을 이미 갖고 있어 회벽 표면으로 칠한다. */
export const VILLAGE_KIT_SLOTS: ReadonlySet<WorldModelSlot> = new Set<WorldModelSlot>([
  "village-wall",
  "village-post",
  "village-crown",
  "village-fence",
  "village-flag",
  "village-medallion",
  "village-yard",
  "village-woodpile",
  "village-garden",
  "village-bed",
  "village-lantern",
  "village-tuft",
  "village-ivy",
]);

/** Blender에서 실제 크기로 만들고 기둥·앉는 자리를 원점에 둔 길가 시설. 팔이나 등이 한쪽으로 나와도 놓인 자리가 밀리지 않는다. */
const WAYSIDE_SLOTS: ReadonlySet<WorldModelSlot> = new Set<WorldModelSlot>([
  "streetlamp",
  "bench",
  "road-milestone",
  "signpost",
  "village-signpost",
  "lantern-arch",
]);

function isBuildingSlot(slot: WorldModelSlot): boolean {
  return (
    WAYSIDE_SLOTS.has(slot)
    || isCitadelDistrictSlot(slot)
    || slot.startsWith("district-tier2") || slot.startsWith("district-tier3")
    || VILLAGE_KIT_SLOTS.has(slot)
    || slot === "village-gate-stone" || slot === "village-gate-wood" || slot === "guild-hall"
    || slot === "windmill" || slot === "pavilion" || slot === "lighthouse"
  );
}

function resolveBuildingSurface(mat: Material, slot: WorldModelSlot): number {
  const lower = mat.name.toLowerCase();
  if (slot === "village-gate-wood") {
    // 목재 정문은 지붕 널이 틴트를 받아 사령관 색을 드러내고, 나머지는 원래 색을 지킨다.
    return lower.includes("woodwarm") ? SURFACE_TINTED_ROOF : /wood|timber|bark/u.test(lower) ? SURFACE_WOOD : SURFACE_PLAIN;
  }
  if (lower.includes("plaster")) return isCitadelDistrictSlot(slot) ? SURFACE_STONE : SURFACE_PLASTER;
  if (lower.includes("stone")) return SURFACE_STONE;
  if (/wood|timber|bark/u.test(lower)) return SURFACE_WOOD;
  return SURFACE_PLAIN;
}

interface SurfaceIsland {
  readonly entry: number;
  readonly vertices: number[];
  readonly box: Box3;
}

/** 서로 이어진 면끼리 묶는다. 같은 자리에 겹친 정점은 하나로 본다. */
function splitSurfaceIslands(sub: TemplateSubMesh, entry: number): SurfaceIsland[] {
  const pos = sub.geometry.getAttribute("position");
  if (!pos) return [];
  const index = sub.geometry.getIndex();
  const parent = Array.from({ length: pos.count }, (_, i) => i);
  const find = (i: number): number => {
    let cur = i;
    while (parent[cur] !== cur) cur = parent[cur] = parent[parent[cur]!]!;
    return cur;
  };
  const points: Vector3[] = [];
  const welded = new Map<string, number>();
  for (let i = 0; i < pos.count; i += 1) {
    const point = new Vector3().fromBufferAttribute(pos, i).applyMatrix4(sub.localMatrix);
    points.push(point);
    const key = `${Math.round(point.x * 500)},${Math.round(point.y * 500)},${Math.round(point.z * 500)}`;
    const seen = welded.get(key);
    if (seen === undefined) welded.set(key, i);
    else parent[find(i)] = find(seen);
  }
  const count = index ? index.count : pos.count;
  for (let i = 0; i + 2 < count; i += 3) {
    const a = find(index ? index.getX(i) : i);
    parent[find(index ? index.getX(i + 1) : i + 1)] = a;
    parent[find(index ? index.getX(i + 2) : i + 2)] = a;
  }
  const islands = new Map<number, SurfaceIsland>();
  for (let i = 0; i < pos.count; i += 1) {
    const root = find(i);
    let island = islands.get(root);
    if (!island) islands.set(root, (island = { entry, vertices: [], box: new Box3() }));
    island.vertices.push(i);
    island.box.expandByPoint(points[i]!);
  }
  return [...islands.values()];
}

/**
 * 건물 병합용 표면 속성(종류, 처마까지 남은 높이)을 굽는다.
 * 처마 거리는 높이에 선형이라 정점이 적은 큰 벽면에서도 그늘이 정확한 자리에 떨어진다.
 */
function bakeBuildingSurface(all: readonly TemplateSubMesh[], slot: WorldModelSlot): Map<TemplateSubMesh, Float32Array> {
  const islands = all.flatMap((sub, i) => splitSurfaceIslands(sub, i));
  const baked = new Map<TemplateSubMesh, Float32Array>();
  const point = new Vector3();
  for (const island of islands) {
    const sub = all[island.entry]!;
    let out = baked.get(sub);
    if (!out) baked.set(sub, (out = new Float32Array(sub.geometry.getAttribute("position")!.count * 2)));
    const { min, max } = island.box;
    let eaveY = Number.POSITIVE_INFINITY;
    for (const cover of islands) {
      if (cover === island) continue;
      const c = cover.box;
      if (c.min.y < max.y - (max.y - min.y) * 0.35 || c.min.y >= eaveY) continue;
      if (c.min.x > min.x + 0.02 || c.max.x < max.x - 0.02 || c.min.z > min.z + 0.02 || c.max.z < max.z - 0.02) continue;
      eaveY = c.min.y;
    }
    const surface = resolveBuildingSurface(sub.material, slot);
    const pos = sub.geometry.getAttribute("position")!;
    for (const vi of island.vertices) {
      point.fromBufferAttribute(pos, vi).applyMatrix4(sub.localMatrix);
      out[vi * 2] = surface;
      out[vi * 2 + 1] = Number.isFinite(eaveY) ? eaveY - point.y : NO_EAVE;
    }
  }
  return baked;
}

/**
 * 마을 건물(Tier 2~5)·정문·길드홀이 함께 쓰는 벽체 셰이더.
 * `aSurface`로 회벽·석재·목재를 나눠 줄눈·결·처마 그늘을 월드 좌표로 그리고, 회벽·석재만 인스턴스 색을 받는다(드로우콜 0 증가).
 */
function applyBuildingShader(mat: MeshStandardMaterial, weather: GlbWeatherUniforms): void {
  mat.customProgramCacheKey = () => "the-world-glb-building-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = weather.uNight;
    shader.uniforms["uSnow"] = weather.uSnow;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `${GLB_WORLD_VERTEX_COMMON}\nattribute vec2 aSurface;\nvarying vec2 vSurface;\nvarying float vBuildingBaseY;`,
      )
      .replace(
        "#include <color_vertex>",
        /* glsl */ `
        #include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          if (aSurface.x < 0.5 || (aSurface.x > 2.5 && aSurface.x < 3.5)) vColor.rgb = color.rgb;
          else if (aSurface.x > 3.5) vColor.rgb = instanceColor.rgb;
        #endif
        `,
      )
      .replace(
        "#include <begin_vertex>",
        `${GLB_WORLD_VERTEX_INJECT}
        vSurface = aSurface;
        #ifdef USE_INSTANCING
          vBuildingBaseY = vWorldPosDetail.y - (modelMatrix * instanceMatrix[3]).y;
        #else
          vBuildingBaseY = vWorldPosDetail.y - modelMatrix[3].y;
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\nuniform float uNight;\nuniform float uSnow;\nvarying vec2 vSurface;\nvarying float vBuildingBaseY;\n${GLB_WORLD_NOISE_GLSL}`,
      )
      .replace(
        "#include <map_fragment>",
        /* glsl */ `
        #ifdef USE_MAP
          // 줄눈이 있는 큰 석재는 그림의 균열과 얼룩을 옅게 남긴다.
          vec3 unpainted = diffuseColor.rgb;
          #include <map_fragment>
          if (vSurface.x > 1.5 && vSurface.x < 2.5) {
            diffuseColor.rgb = mix(unpainted, diffuseColor.rgb, 0.24);
          }
        #endif
        `,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 wn = normalize(vWorldNormDetail);
          float wallMask = smoothstep(0.18, 0.65, 1.0 - abs(wn.y));
          float isPlaster = step(0.5, vSurface.x) * step(vSurface.x, 1.5);
          float isStone = step(1.5, vSurface.x) * step(vSurface.x, 2.5);
          float isWood = step(2.5, vSurface.x) * step(vSurface.x, 3.5);
          float isRoof = step(3.5, vSurface.x);
          vec2 hDir = wn.xz;
          float hLen = length(hDir);
          vec2 tangent = hLen > 0.001 ? vec2(-hDir.y, hDir.x) / hLen : vec2(1.0, 0.0);
          float along = dot(vWorldPosDetail.xz, tangent);
          float nCoarse = twValueNoise3D(vWorldPosDetail * 2.1);
          float nFine = twValueNoise3D(vWorldPosDetail * 8.5);
          vec3 paint = vec3(1.0 + (nCoarse * 0.6 + nFine * 0.4 - 0.5) * 0.09);

          // 석재: 엇갈린 다듬돌, 얇은 그늘 줄눈과 돌마다 다른 온기. 멀어지면 줄눈을 평균색으로 거둔다.
          float rowCoord = vBuildingBaseY * 3.1;
          float rowIdx = floor(rowCoord);
          vec2 walk = fwidth(vWorldPosDetail.xz);
          // 둥근 탑은 접선 좌표가 어긋나므로 둘레를 열 칸으로 나눈 각도 좌표를 쓴다.
          float curved = step(0.05, length(fwidth(wn)) / max(length(walk), 1e-5));
          float ring = hLen > 0.001 ? atan(hDir.y, hDir.x) * 1.5915494 : 0.0;
          float colCoord = mix(along * 1.85, ring, curved) + mod(rowIdx, 2.0) * 0.5;
          float detail = 1.0 - smoothstep(0.12, 0.50, max(fwidth(rowCoord), dot(walk, abs(tangent)) * 1.85));
          vec2 cell = vec2(fract(colCoord), fract(rowCoord));
          vec2 edge = min(cell, 1.0 - cell) / vec2(1.85, 3.1);
          float joint = 1.0 - smoothstep(0.010, 0.034, min(edge.x, edge.y));
          float lit = smoothstep(0.75, 0.97, cell.y) * (1.0 - joint);
          float seed = twHash31(vec3(floor(colCoord), rowIdx, floor(dot(hDir, vec2(3.0, 7.0)) * (1.0 - curved) + 0.5)));
          vec3 stone = mix(vec3(1.00, 1.01, 1.04), vec3(1.15, 1.09, 0.99), seed) * (0.98 + 0.13 * fract(seed * 7.3));
          stone *= 1.0 + 0.10 * lit;
          stone *= mix(vec3(1.0), vec3(0.70, 0.68, 0.72), joint);
          paint *= mix(vec3(1.0), stone, isStone * wallMask * detail);

          #ifndef USE_MAP
          // 목재: 결이 부재의 긴 쪽을 따르도록 세로·가로 무늬를 겹친다.
          float grain = twValueNoise3D(vec3(along * 17.0, vWorldPosDetail.y * 1.7, 3.0)) + twValueNoise3D(vec3(along * 1.7, vWorldPosDetail.y * 17.0, 9.0));
          paint *= mix(1.0, 0.86 + 0.26 * grain * 0.5 + 0.03, isWood);
          #endif
          // 회벽: 붓자국 얼룩을 밝은 쪽으로 넣어 원래 색을 지킨다.
          paint *= mix(vec3(1.0), mix(vec3(1.03, 1.02, 1.01), vec3(1.14, 1.13, 1.12), smoothstep(0.30, 0.70, nCoarse)), isPlaster);

          // 목재 정문의 널지붕 단
          float plank = fract(vWorldPosDetail.y * 5.2 + abs(wn.y) * 0.4);
          paint *= mix(1.0, mix(0.76, 1.06, smoothstep(0.0, 0.34, plank)), isRoof * smoothstep(0.05, 0.2, wn.y));

          // 처마 그늘과 옅은 발밑 때. 창·꽃처럼 칠하지 않는 표면도 처마 그늘은 함께 받는다.
          float eave = (1.0 - smoothstep(0.02, 0.52, vSurface.y)) * mix(0.35, 1.0, wallMask) * (1.0 - isRoof);
          paint *= mix(vec3(1.0), vec3(0.60, 0.62, 0.76), eave * 0.72);
          float ground = (1.0 - smoothstep(0.0, 0.46 + 0.20 * nCoarse, vBuildingBaseY)) * wallMask * (1.0 - isRoof);
          paint *= mix(vec3(1.0), vec3(0.88, 0.90, 0.82), ground * 0.8);
          paint *= mix(0.93, 1.05, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));
          diffuseColor.rgb *= paint;
          // 눈 날씨 난간·처마 턱·계단 상향 면 파우더 적설 (수직 벽 불변)
          if (uSnow > 0.005) {
            float topMask = smoothstep(0.42, 0.80, wn.y);
            vec3 snowCol = mix(vec3(0.90, 0.94, 0.98), vec3(0.74, 0.83, 0.94), uNight);
            diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, topMask * (0.78 + 0.22 * nCoarse) * uSnow * 0.76);
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}

/**
 * 마을 박공 지붕·성채 원뿔 첨탑 전용 월드 좌표 스캘럽 기와(슬레이트) 셰이더.
 * 가파른 원뿔 첨탑에서도 기와 단과 능선 입체감이 살아나도록 경사 마스크와 겹침 음영을 강화한다(드로우콜 0 증가).
 */
function applyRoofTileShader(mat: MeshStandardMaterial, weather: GlbWeatherUniforms): void {
  mat.customProgramCacheKey = () => "the-world-glb-roof-tile-v5";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = weather.uNight;
    shader.uniforms["uSnow"] = weather.uSnow;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", GLB_WORLD_VERTEX_COMMON)
      .replace("#include <begin_vertex>", GLB_WORLD_VERTEX_INJECT);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uNight;\nuniform float uSnow;\n${GLB_WORLD_NOISE_GLSL}`)
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 wn = normalize(vWorldNormDetail);
          #ifndef USE_MAP
          // 가파른 원뿔 첨탑(wn.y ≈ 0.18~0.42)부터 일반 박공 지붕까지 기와 결이 고르게 보이도록 확장
          float slopeMask = smoothstep(0.04, 0.18, wn.y) * (1.0 - smoothstep(0.95, 0.995, wn.y));
          vec2 hDir = wn.xz;
          float hLen = length(hDir);
          vec2 tangent = hLen > 0.001 ? vec2(-hDir.y, hDir.x) / hLen : vec2(1.0, 0.0);
          float rowCoord = vWorldPosDetail.y * 4.6;
          float column = dot(vWorldPosDetail.xz, tangent) * 3.35;
          // 시점이 멀어지면 줄눈을 평균색으로 수렴시켜 첨탑의 깜박임을 줄인다.
          // 원뿔·돔에서는 보간된 접선 자체의 변화가 아니라 표면 한 픽셀의 너비만 센다.
          float footprint = max(fwidth(rowCoord), dot(fwidth(vWorldPosDetail.xz), abs(tangent)) * 3.35);
          float detail = 1.0 - smoothstep(0.14, 0.52, footprint);
          float rowIdx = floor(rowCoord);
          float colCoord = column + mod(rowIdx, 2.0) * 0.5;
          float edge = abs(fract(colCoord) - 0.5);
          // 둥근 아랫단 아래의 그림자와 그 위 얇은 빛띠를 한 쌍으로 그린다.
          float lip = fract(rowCoord) - edge * edge * 0.48;
          float bevel = smoothstep(-0.11, 0.0, lip) - smoothstep(0.0, 0.12, lip);
          float shade = mix(0.58, 1.04, smoothstep(0.0, 0.28, lip));
          float joint = 1.0 - 0.24 * smoothstep(0.39, 0.5, edge);
          float tileVar = (twHash31(vec3(floor(colCoord), rowIdx, 1.0)) - 0.5) * 0.22;
          float tileFactor = mix(1.0, (shade + 0.28 * bevel) * joint + tileVar, slopeMask * detail);
          float roofHemi = mix(0.90, 1.07, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));
          diffuseColor.rgb *= tileFactor * roofHemi;
          // 볕에 바랜 기와와 그늘에 앉은 옅은 이끼. 지붕 색을 읽는 데 지장 없는 폭만 흔든다.
          float roofAge = twValueNoise3D(vWorldPosDetail * 0.95);
          float roofSpeck = twHash31(vec3(floor(colCoord), rowIdx, 5.0));
          diffuseColor.rgb *= mix(vec3(1.0), vec3(1.13, 1.09, 1.02), smoothstep(0.50, 0.78, roofAge) * slopeMask);
          float moss = (1.0 - smoothstep(0.24, 0.42, roofAge)) * step(0.45, roofSpeck) * slopeMask * detail;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.55 + vec3(0.10, 0.19, 0.05), moss * 0.42);
          #endif
          // 눈 날씨 마을 지붕·첨탑 상향 면 파우더 적설 + 야간 달빛 설경 알베도 유지 (uSnow=0 완전 불변)
          if (uSnow > 0.005) {
            float roofUp = smoothstep(0.18, 0.62, wn.y);
            float drift = 0.80 + 0.20 * twValueNoise3D(vWorldPosDetail * 1.35);
            float frostHi = smoothstep(0.55, 0.90, wn.y) * 0.10;
            float rLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 cooledRoof = mix(diffuseColor.rgb, vec3(rLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), roofUp * uSnow * 0.45);
            vec3 roofSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
            float snowAmt = clamp((roofUp * drift * 0.78 + frostHi) * uSnow, 0.0, 0.85);
            diffuseColor.rgb = mix(cooledRoof, roofSnowCol, snowAmt);
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}

/**
 * `RoofTint` 지붕 머티리얼에 경사면·돔 전용 월드 좌표 기와/널판지 겹침 음영을 주입한다.
 * 건축용 기와와 별개로 소품 및 차양의 기존 널판지 패턴을 유지한다.
 */
function applyRoofShingleShader(
  mat: MeshStandardMaterial,
  weather: GlbWeatherUniforms,
  opts?: { readonly canopySnow?: boolean | undefined },
): void {
  const isCanopySnow = opts?.canopySnow === true;
  mat.customProgramCacheKey = () => (isCanopySnow ? "the-world-glb-roof-shingle-canopy-v1" : "the-world-glb-roof-shingle-v3");
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = weather.uNight;
    shader.uniforms["uSnow"] = weather.uSnow;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", GLB_WORLD_VERTEX_COMMON)
      .replace("#include <begin_vertex>", GLB_WORLD_VERTEX_INJECT);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uNight;\nuniform float uSnow;\n${GLB_WORLD_NOISE_GLSL}`)
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 wn = normalize(vWorldNormDetail);
          float slopeMask = smoothstep(0.08, 0.30, wn.y) * (1.0 - smoothstep(0.95, 0.995, wn.y));
          vec2 hDir = wn.xz;
          float hLen = length(hDir);
          vec2 tangent = hLen > 0.001 ? vec2(-hDir.y, hDir.x) / hLen : vec2(1.0, 0.0);
          float rowCoord = vWorldPosDetail.y * 4.5;
          float rowIdx = floor(rowCoord);
          float rowFrac = fract(rowCoord);
          float colCoord = dot(vWorldPosDetail.xz, tangent) * 3.1 + mod(rowIdx, 2.0) * 0.5;
          float colIdx = floor(colCoord);
          float colFrac = fract(colCoord);
          float lipShadow = mix(0.84, 1.04, smoothstep(0.0, 0.18, rowFrac));
          float colSeam = mix(0.92, 1.0, smoothstep(0.0, 0.08, colFrac) * smoothstep(0.0, 0.08, 1.0 - colFrac));
          float tileVar = (twHash31(vec3(colIdx, rowIdx, floor((vWorldPosDetail.x + vWorldPosDetail.z) * 0.25))) - 0.5) * 0.11;
          float shingleFactor = mix(1.0, lipShadow * colSeam * (1.0 + tileVar), slopeMask);
          float roofHemi = mix(0.91, 1.06, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));
          diffuseColor.rgb *= shingleFactor * roofHemi;
          // 눈 날씨 종각·우물 등 소품 지붕 파우더 적설 통일 + 야간 달빛 설경 유지 (uSnow=0 불변)
          if (uSnow > 0.005) {
            float roofUp = smoothstep(${isCanopySnow ? "-0.22" : "0.22"}, ${isCanopySnow ? "0.32" : "0.64"}, wn.y);
            float drift = 0.80 + 0.20 * twValueNoise3D(vWorldPosDetail * 1.35);
            float frostHi = smoothstep(0.55, 0.90, wn.y) * 0.10;
            float rLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            ${isCanopySnow ? `
            // 소집종 지붕의 돌출 리브·처마 측면까지 겨울 저채도·적설로 통일(아랫면은 은은한 음영 유지)
            float eaveWrap = smoothstep(-0.32, 0.10, wn.y);
            vec3 cooledRoof = mix(diffuseColor.rgb, vec3(rLuma) * mix(vec3(0.94, 0.96, 1.00), vec3(0.80, 0.87, 0.96), uNight), eaveWrap * uSnow * 0.72);
            vec3 roofSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
            float snowAmt = clamp((roofUp * drift * 0.78 + frostHi + eaveWrap * 0.28) * uSnow, 0.0, 0.90);
            diffuseColor.rgb = mix(cooledRoof, roofSnowCol, snowAmt);
            ` : `
            vec3 cooledRoof = mix(diffuseColor.rgb, vec3(rLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), roofUp * uSnow * 0.45);
            vec3 roofSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
            float snowAmt = clamp((roofUp * drift * 0.78 + frostHi) * uSnow, 0.0, 0.86);
            diffuseColor.rgb = mix(cooledRoof, roofSnowCol, snowAmt);
            `}
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}

function extractMergedSlotGeometry(template: LoadedTemplate, options?: LoadSlotGeometryOptions): BufferGeometry | null {
  if (template.subMeshes.length === 0) return null;

  const baseScale = options?.scale ?? 1;
  const normScale =
    options?.targetHeight !== undefined && template.boundsHeight > 0.001
      ? (options.targetHeight / template.boundsHeight) * baseScale
      : baseScale;

  const normMat = new Matrix4().makeScale(normScale, normScale, normScale);
  const translateMat = new Matrix4().makeTranslation(
    -template.boundsCenterX,
    -template.boundsMinY,
    -template.boundsCenterZ,
  );
  normMat.multiply(translateMat);

  const mergedPositions: number[] = [];
  const mergedNormals: number[] = [];
  const tmpV = new Vector3();
  const tmpN = new Vector3();
  const combinedMat = new Matrix4();
  const normalMat = new Matrix4();
  let minY = Infinity;
  let maxY = -Infinity;

  for (const sub of template.subMeshes) {
    const srcGeo = sub.geometry;
    const posAttr = srcGeo.getAttribute("position");
    if (!posAttr) continue;
    const normAttr = srcGeo.getAttribute("normal");
    const index = srcGeo.getIndex();

    combinedMat.multiplyMatrices(normMat, sub.localMatrix);
    normalMat.copy(combinedMat).invert().transpose();

    const pushVertex = (vi: number) => {
      tmpV.fromBufferAttribute(posAttr, vi).applyMatrix4(combinedMat);
      mergedPositions.push(tmpV.x, tmpV.y, tmpV.z);
      if (tmpV.y < minY) minY = tmpV.y;
      if (tmpV.y > maxY) maxY = tmpV.y;

      if (normAttr) {
        tmpN.fromBufferAttribute(normAttr, vi).transformDirection(normalMat).normalize();
        // 잔디 등 초원 자연물 쉐이딩이 자연스럽도록 부드럽게 상향 보정 가능
        mergedNormals.push(tmpN.x, tmpN.y, tmpN.z);
      } else {
        mergedNormals.push(0, 1, 0);
      }
    };

    if (index) {
      for (let i = 0; i < index.count; i += 1) {
        pushVertex(index.getX(i));
      }
    } else {
      for (let i = 0; i < posAttr.count; i += 1) {
        pushVertex(i);
      }
    }
  }

  if (mergedPositions.length === 0) return null;

  const vertCount = mergedPositions.length / 3;
  const bladeH = new Float32Array(vertCount);
  const spanY = Math.max(0.001, maxY - minY);
  for (let i = 0; i < vertCount; i += 1) {
    const py = mergedPositions[i * 3 + 1]!;
    bladeH[i] = Math.max(0, Math.min(1, (py - minY) / spanY));
  }

  const out = new BufferGeometry();
  out.setAttribute("position", new BufferAttribute(new Float32Array(mergedPositions), 3));
  out.setAttribute("normal", new BufferAttribute(new Float32Array(mergedNormals), 3));
  out.setAttribute("aBladeH", new BufferAttribute(bladeH, 1));
  out.computeBoundingSphere();
  return markSharedGeometry(out);
}

const WHITE_COLOR = new Color(0xffffff);
const TMP_COLOR = new Color();
const TMP_POS = new Vector3();
const TMP_SCALE = new Vector3();
const TMP_EULER = new Euler();
const TMP_QUAT = new Quaternion();
const TMP_INST_MAT = new Matrix4();
const TMP_FINAL_MAT = new Matrix4();
const TMP_NORM_MAT = new Matrix4();
const TMP_TRANS_MAT = new Matrix4();

export function createWorldAssetRegistry(
  options?: {
    readonly onAssetMounted?: (object: Object3D) => void;
    readonly compileObject?: (object: Object3D) => Promise<void>;
    readonly isBootReady?: () => boolean;
  },
): WorldAssetRegistry {
  const loader = new GLTFLoader();
  const cache = new Map<WorldModelSlot, Promise<LoadedTemplate | null>>();
  const loadedTemplates: LoadedTemplate[] = [];
  const extractedGeometries = new Map<string, Promise<BufferGeometry | null>>();
  const ownedExtractedGeos: BufferGeometry[] = [];
  const tintedMaterialCache = new Map<string, MeshStandardMaterial>();
  const windowGlowMaterials = new Set<MeshStandardMaterial>();
  const activeMixers = new Set<AnimationMixer>();
  const mergedGeometries: BufferGeometry[] = [];
  const clothTimeUniform = { value: 0 };
  const glbWeatherUniforms: GlbWeatherUniforms = {
    uNight: { value: 0 },
    uSnow: { value: 0 },
  };
  const mergedOrganicPropMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.93,
    metalness: 0.0,
    envMapIntensity: 0.46,
    side: DoubleSide,
  });
  applyOrganicPropShader(mergedOrganicPropMaterial, clothTimeUniform, glbWeatherUniforms);
  markSharedMaterial(mergedOrganicPropMaterial);
  const mergedMatteMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.82,
    metalness: 0.02,
    envMapIntensity: 0.78,
  });
  applyMatteSurfaceShader(mergedMatteMaterial, glbWeatherUniforms, {
    cacheKey: "the-world-glb-matte-surface-v3",
    snowStrength: 0.74,
  });
  markSharedMaterial(mergedMatteMaterial);

  // 원래 바람·눈 표현은 그대로 두고, UV가 있는 자연물만 공용 그림을 쓴다.
  function paintedVariant(source: MeshStandardMaterial): MeshStandardMaterial {
    const painted = markSharedMaterial(source.clone());
    painted.userData["storybook"] = true;
    painted.onBeforeCompile = source.onBeforeCompile;
    painted.customProgramCacheKey = source.customProgramCacheKey;
    return painted;
  }
  const paintedOrganic = paintedVariant(mergedOrganicPropMaterial);
  const paintedStone = paintedVariant(mergedMatteMaterial);
  const mergedDeckMatteMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.02,
    envMapIntensity: 0.72,
  });
  const deckFinish = {
    cacheKey: "the-world-glb-deck-matte-v2",
    snowStrength: 0.28,
    deckEdgeFrost: true,
  };
  applyMatteSurfaceShader(mergedDeckMatteMaterial, glbWeatherUniforms, deckFinish);
  markSharedMaterial(mergedDeckMatteMaterial);
  const mergedAquaticFloraMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.0,
    envMapIntensity: 0.62,
  });
  applyAquaticFloraShader(mergedAquaticFloraMaterial, glbWeatherUniforms);
  markSharedMaterial(mergedAquaticFloraMaterial);
  const mergedPergolaFoliageMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.0,
    envMapIntensity: 0.62,
  });
  applyAquaticFloraShader(mergedPergolaFoliageMaterial, glbWeatherUniforms, { canopySnow: true });
  markSharedMaterial(mergedPergolaFoliageMaterial);
  const mergedBuildingMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.84,
    metalness: 0.03,
    envMapIntensity: 0.76,
  });
  applyBuildingShader(mergedBuildingMaterial, glbWeatherUniforms);
  markSharedMaterial(mergedBuildingMaterial);
  // UV가 있는 마을 모델은 한 장의 그림을 공유한다. 이전 월드 파일로 대체되면 정점 색을 쓴다.
  const paintedBuilding = mergedBuildingMaterial.clone();
  paintedBuilding.userData["storybook"] = true;
  applyBuildingShader(paintedBuilding, glbWeatherUniforms);
  markSharedMaterial(paintedBuilding);
  const mergedTrophyStatueMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.80,
    metalness: 0.04,
    envMapIntensity: 0.80,
  });
  const trophyFinish = {
    cacheKey: "the-world-glb-trophy-pedestal-v1",
    snowStrength: 0.50,
    trophyPedestalUplight: true,
  };
  applyMatteSurfaceShader(mergedTrophyStatueMaterial, glbWeatherUniforms, trophyFinish);
  markSharedMaterial(mergedTrophyStatueMaterial);
  const mergedMetallicMaterial = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.78,
    envMapIntensity: 0.90,
  });
  markSharedMaterial(mergedMetallicMaterial);
  const IDENTITY_MAT4 = new Matrix4();

  let lastNightFactor = 0;
  let disposed = false;
  let bootReady = options?.isBootReady ? options.isBootReady() : true;
  const deferredPrewarmSlots: WorldModelSlot[] = [];

  // 프레임 분산 점진적 GLB 마운트 큐 (초기 진입 시 48종 동시 마운트/셰이더 컴파일 프리징 방지)
  const PRIORITY_PLAZA_SLOTS: ReadonlySet<WorldModelSlot> = new Set([
    "guild-hall",
    "windmill",
    "well",
    "campfire",
    "quest-board",
    "parade-bell",
    "mailbox",
    "starlight-pond-rim",
    "bridge",
  ]);

  // 동시 GLB 파싱·지오메트리 병합 상한: 1차 가시 셰이더 부트가 끝난 뒤 빠르게 스트리밍해
  // 진입 직후 46종 일괄 경합은 피하면서도 3~7s 내 전체 GLB 교체를 마쳐 후속 상호작용 지연 전가를 막는다.
  const MAX_CONCURRENT_GLB_LOADS = 4;
  const INITIAL_REVEAL_CONCURRENT_GLB_LOADS = 6;
  let activeGlbLoads = 0;
  let initialFastDrainActive = false;
  let initialAssetsTotal = 0;
  let initialAssetsDone = 0;
  const initialAssetProgressListeners = new Set<(done: number, total: number) => void>();
  const initialAssetWaiters: (() => void)[] = [];
  const pendingLoadQueue: { readonly slot: WorldModelSlot; readonly url: string; priority: number; readonly start: () => void }[] = [];

  // 셰이더를 준비하는 동안 모델 파일을 미리 받아 둔다. 파싱과 마운트는 메인 스레드를 쓰므로 지금처럼 셰이더가 끝난 뒤에 한다.
  // 브라우저의 출처당 연결 6개를 다 쓰면 콘솔의 요청이 밀리므로 그보다 적게 받는다.
  const MAX_CONCURRENT_PREFETCHES = 4;
  const prefetchedFiles = new Map<string, Promise<ArrayBuffer>>();
  const prefetcher = new FileLoader();
  prefetcher.setResponseType("arraybuffer");
  let activePrefetches = 0;
  let prefetchScheduled = false;

  function schedulePrefetch(): void {
    if (prefetchScheduled || bootReady || disposed || typeof window === "undefined") return;
    prefetchScheduled = true;
    // 장면을 짓는 동안 요청이 한꺼번에 쌓이므로, 다 쌓인 뒤 중요한 것부터 받는다.
    queueMicrotask(() => {
      prefetchScheduled = false;
      pumpPrefetch();
    });
  }

  function pumpPrefetch(): void {
    if (bootReady || disposed) return;
    const waiting = pendingLoadQueue.filter((item) => !prefetchedFiles.has(item.url)).sort((a, b) => a.priority - b.priority);
    for (const { url } of waiting) {
      if (activePrefetches >= MAX_CONCURRENT_PREFETCHES) return;
      if (prefetchedFiles.has(url)) continue;
      activePrefetches += 1;
      const file = prefetcher.loadAsync(url).then((data) => data as ArrayBuffer);
      prefetchedFiles.set(url, file);
      const settle = (): void => {
        activePrefetches -= 1;
        pumpPrefetch();
      };
      file.then(settle, settle);
    }
  }

  let parseTurn: Promise<void> = Promise.resolve();
  function yieldParseTurn(): Promise<void> {
    parseTurn = parseTurn.then(() => new Promise((resolve) => {
      window.setTimeout(resolve, 0);
    }));
    return parseTurn;
  }

  /** 미리 받은 파일이 있으면 그것을 파싱하고, 없거나 받지 못했으면 평소처럼 불러온다. */
  function loadGltf(url: string): Promise<GLTF> {
    const file = prefetchedFiles.get(url);
    if (!file) return loader.loadAsync(url);
    prefetchedFiles.delete(url);
    return file.then(
      async (data) => {
        // 이미 받아 둔 파일은 기다림 없이 풀려 여러 개가 한 덩어리로 이어진다. 하나마다 차례를 넘겨 화면이 멈추지 않게 한다.
        await yieldParseTurn();
        return loader.parseAsync(data, LoaderUtils.extractUrlBase(url));
      },
      (error: unknown) => {
        if (disposed) throw error;
        return loader.loadAsync(url);
      },
    );
  }

  function resolveInitialAssetWaiters(): void {
    initialFastDrainActive = false;
    while (initialAssetWaiters.length > 0) {
      initialAssetWaiters.shift()!();
    }
  }

  function registerInitialRequiredTask(): () => void {
    initialAssetsTotal += 1;
    let settled = false;
    return () => {
      if (settled) return;
      settled = true;
      initialAssetsDone += 1;
      for (const listener of initialAssetProgressListeners) {
        listener(initialAssetsDone, initialAssetsTotal);
      }
      if (initialAssetsDone >= initialAssetsTotal) {
        resolveInitialAssetWaiters();
      }
    };
  }

  function pumpLoadQueue(): void {
    const maxLoads = initialFastDrainActive ? INITIAL_REVEAL_CONCURRENT_GLB_LOADS : MAX_CONCURRENT_GLB_LOADS;
    if (disposed || !bootReady || activeGlbLoads >= maxLoads || pendingLoadQueue.length === 0) return;
    pendingLoadQueue.sort((a, b) => a.priority - b.priority);
    while (!disposed && bootReady && activeGlbLoads < maxLoads && pendingLoadQueue.length > 0) {
      const next = pendingLoadQueue.shift()!;
      activeGlbLoads += 1;
      next.start();
    }
  }

  // GLB 셰이더 컴파일 제한 큐: 동시 컴파일을 2개로 제한해 커맨드 버퍼 Flush 스톨 없이 빠르게 완료한다.
  const MAX_CONCURRENT_GLB_COMPILES = 2;
  let activeGlbCompiles = 0;
  let compilePumpRafId: number | null = null;
  const pendingCompileQueue: { readonly object: Object3D; readonly resolve: () => void }[] = [];

  function enqueueCompileObject(object: Object3D): Promise<void> {
    if (disposed || !options?.compileObject) return Promise.resolve();
    return new Promise<void>((resolve) => {
      pendingCompileQueue.push({ object, resolve });
      pumpCompileQueue();
    });
  }

  function pumpCompileQueue(): void {
    if (disposed || !options?.compileObject) return;
    while (!disposed && activeGlbCompiles < MAX_CONCURRENT_GLB_COMPILES && pendingCompileQueue.length > 0) {
      activeGlbCompiles += 1;
      const item = pendingCompileQueue.shift()!;
      void options.compileObject(item.object).finally(() => {
        activeGlbCompiles = Math.max(0, activeGlbCompiles - 1);
        item.resolve();
        if (disposed || pendingCompileQueue.length === 0) return;
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          if (compilePumpRafId === null) {
            compilePumpRafId = window.requestAnimationFrame(() => {
              compilePumpRafId = null;
              pumpCompileQueue();
            });
          }
        } else {
          pumpCompileQueue();
        }
      });
    }
  }

  // 템플릿을 받았고 셰이더 변형까지 컴파일된 슬롯은 대기열 없이 바로 보인다.
  const readyTemplates = new Map<WorldModelSlot, LoadedTemplate>();
  const compiledVariants = new Set<string>();

  function variantKey(mesh: Mesh): string {
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const instancing = mesh instanceof InstancedMesh ? (mesh.instanceColor ? 2 : 1) : 0;
    return `${mat?.id ?? 0}:${instancing}:${mesh.castShadow ? 1 : 0}:${mesh.receiveShadow ? 1 : 0}`;
  }

  function meshesOf(root: Object3D): Mesh[] {
    const meshes: Mesh[] = [];
    root.traverse((child) => {
      if (child instanceof Mesh) meshes.push(child);
    });
    return meshes;
  }

  function isCompiled(meshes: readonly Mesh[]): boolean {
    return !options?.compileObject || meshes.every((mesh) => compiledVariants.has(variantKey(mesh)));
  }

  function markCompiled(meshes: readonly Mesh[]): void {
    for (const mesh of meshes) compiledVariants.add(variantKey(mesh));
  }

  /** 같은 변형은 한 번만 컴파일한다. */
  async function compileVariants(meshes: readonly Mesh[]): Promise<void> {
    // 새 슬롯에도 앞서 준비한 공용 재질과 새 재질이 섞여 있다.
    const missing = new Map<string, Mesh>();
    for (const mesh of meshes) {
      const key = variantKey(mesh);
      if (!compiledVariants.has(key)) missing.set(key, mesh);
    }
    await Promise.all([...missing.values()].map(enqueueCompileObject));
    for (const key of missing.keys()) compiledVariants.add(key);
  }

  function disposeInstances(meshes: readonly Mesh[]): void {
    for (const mesh of meshes) {
      if (mesh instanceof InstancedMesh) mesh.dispose();
    }
  }

  interface PendingMountTask {
    readonly priority: number;
    readonly run: () => void;
  }
  const pendingMountQueue: PendingMountTask[] = [];
  let mountDrainRafId: number | null = null;
  const MOUNT_FRAME_BUDGET_MS = 4.0;
  const MAX_MOUNTS_PER_FRAME = 2;
  const INITIAL_REVEAL_MOUNT_BUDGET_MS = 10.0;
  const INITIAL_REVEAL_MOUNTS_PER_FRAME = 6;

  function scheduleMountDrain(): void {
    if (disposed || !bootReady || mountDrainRafId !== null || pendingMountQueue.length === 0) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      while (pendingMountQueue.length > 0) {
        pendingMountQueue.shift()!.run();
      }
      return;
    }
    mountDrainRafId = window.requestAnimationFrame(() => {
      mountDrainRafId = null;
      if (disposed) {
        pendingMountQueue.length = 0;
        return;
      }
      if (!bootReady) return;
      pendingMountQueue.sort((a, b) => a.priority - b.priority);
      const maxMounts = initialFastDrainActive ? INITIAL_REVEAL_MOUNTS_PER_FRAME : MAX_MOUNTS_PER_FRAME;
      const frameBudgetMs = initialFastDrainActive ? INITIAL_REVEAL_MOUNT_BUDGET_MS : MOUNT_FRAME_BUDGET_MS;
      const start = performance.now();
      let executed = 0;
      while (pendingMountQueue.length > 0 && executed < maxMounts) {
        const task = pendingMountQueue.shift()!;
        task.run();
        executed += 1;
        if (performance.now() - start >= frameBudgetMs) break;
      }
      if (pendingMountQueue.length > 0) {
        scheduleMountDrain();
      }
    });
  }

  function enqueueProgressiveMount(slot: WorldModelSlot, run: () => void, priorityOverride?: number): void {
    if (disposed) return;
    pendingMountQueue.push({
      priority: priorityOverride ?? (PRIORITY_PLAZA_SLOTS.has(slot) ? 0 : 1),
      run,
    });
    scheduleMountDrain();
  }

  function classifyMergeBucket(
    mat: Material,
    isRoofTint: boolean,
    slot?: WorldModelSlot,
  ): "matte" | "metallic" | "pergolaFoliage" | null {
    if (isRoofTint || isRoofSurfaceMaterial(mat, slot) || isWindowGlowMaterial(mat)) return null;
    if (slot === "starlight-pond-rim" && isAquaticFloraMaterial(mat, slot)) return null;
    if (!(mat instanceof MeshStandardMaterial)) return null;
    if (
      mat.transparent
      || mat.alphaTest > 0
      || mat.polygonOffset
      || mat.map
      || mat.normalMap
      || mat.roughnessMap
      || mat.metalnessMap
      || mat.emissiveMap
      || mat.alphaMap
      || mat.aoMap
    ) {
      return null;
    }
    if (mat.emissiveIntensity > 0.01 && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.01) {
      return null;
    }
    if (isPergolaFoliageMaterial(mat, slot)) return "pergolaFoliage";
    if (mat.metalness >= 0.35) return "metallic";
    // 반짝이는 유리/수면 재질(roughness < 0.35)은 별도 유지해 온실 유리 반사감을 보존한다.
    if (mat.roughness < 0.35) return null;
    return "matte";
  }

  function mergeVertexColorBucket(
    entries: readonly TemplateSubMesh[],
    targetMaterial: MeshStandardMaterial,
    surfaces?: ReadonlyMap<TemplateSubMesh, Float32Array>,
  ): TemplateSubMesh {
    let totalVerts = 0;
    let totalIndices = 0;
    let detailIndices = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const geo = entries[i]!.geometry;
      const pos = geo.getAttribute("position");
      if (!pos || pos.count === 0) continue;
      totalVerts += pos.count;
      totalIndices += geo.index ? geo.index.count : pos.count;
      if (geo.index && geo.userData["farIndexCount"] !== undefined) {
        detailIndices += geo.index.count - geo.userData["farIndexCount"];
      }
    }

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const colors = new Float32Array(totalVerts * 3);
    const uvs = targetMaterial.userData["storybook"] ? new Uint16Array(totalVerts * 2) : null;
    const surface = surfaces ? new Float32Array(totalVerts * 2) : null;
    const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

    const vPos = new Vector3();
    const vNorm = new Vector3();
    const normMat = new Matrix3();
    let vOffset = 0;
    let iOffset = 0;
    let detailOffset = totalIndices - detailIndices;

    for (let ei = 0; ei < entries.length; ei += 1) {
      const entry = entries[ei]!;
      const geo = entry.geometry;
      const posAttr = geo.getAttribute("position");
      if (!posAttr || posAttr.count === 0) continue;
      let normAttr = geo.getAttribute("normal");
      if (!normAttr) {
        geo.computeVertexNormals();
        normAttr = geo.getAttribute("normal");
      }
      const colAttr = geo.getAttribute("color");
      const mat = entry.material as MeshStandardMaterial;
      const mr = mat.color.r;
      const mg = mat.color.g;
      const mb = mat.color.b;
      const lm = entry.localMatrix;
      normMat.getNormalMatrix(lm);
      const flipWinding = lm.determinant() < 0;
      const baked = surfaces?.get(entry);
      if (surface && baked) surface.set(baked, vOffset * 2);
      if (uvs) {
        const uv = geo.getAttribute("uv");
        for (let vi = 0; vi < posAttr.count; vi++) {
          uvs[(vOffset + vi) * 2] = Math.round(uv.getX(vi) * 65535);
          uvs[(vOffset + vi) * 2 + 1] = Math.round(uv.getY(vi) * 65535);
        }
      }

      for (let vi = 0; vi < posAttr.count; vi += 1) {
        vPos.fromBufferAttribute(posAttr, vi).applyMatrix4(lm);
        const dst = (vOffset + vi) * 3;
        positions[dst] = vPos.x;
        positions[dst + 1] = vPos.y;
        positions[dst + 2] = vPos.z;

        if (normAttr) {
          vNorm.fromBufferAttribute(normAttr, vi).applyMatrix3(normMat).normalize();
        } else {
          vNorm.set(0, 1, 0);
        }
        normals[dst] = vNorm.x;
        normals[dst + 1] = vNorm.y;
        normals[dst + 2] = vNorm.z;

        if (colAttr) {
          colors[dst] = colAttr.getX(vi) * mr;
          colors[dst + 1] = colAttr.getY(vi) * mg;
          colors[dst + 2] = colAttr.getZ(vi) * mb;
        } else {
          colors[dst] = mr;
          colors[dst + 1] = mg;
          colors[dst + 2] = mb;
        }
      }

      const idxAttr = geo.index;
      if (idxAttr) {
        // 원경에서 생략할 장식은 재질을 합친 뒤에도 인덱스 끝에 모은다.
        const farCount = geo.userData["farIndexCount"] ?? idxAttr.count;
        for (let ii = 0; ii < idxAttr.count; ii += 3) {
          const a = idxAttr.getX(ii) + vOffset;
          const b = idxAttr.getX(ii + 1) + vOffset;
          const c = idxAttr.getX(ii + 2) + vOffset;
          const dst = ii < farCount ? iOffset : detailOffset;
          indices[dst] = a;
          indices[dst + 1] = flipWinding ? c : b;
          indices[dst + 2] = flipWinding ? b : c;
          if (ii < farCount) iOffset += 3;
          else detailOffset += 3;
        }
      } else {
        for (let ii = 0; ii < posAttr.count; ii += 3) {
          const a = ii + vOffset;
          const b = ii + 1 + vOffset;
          const c = ii + 2 + vOffset;
          indices[iOffset] = a;
          indices[iOffset + 1] = flipWinding ? c : b;
          indices[iOffset + 2] = flipWinding ? b : c;
          iOffset += 3;
        }
      }
      vOffset += posAttr.count;
    }

    const merged = new BufferGeometry();
    merged.setAttribute("position", new BufferAttribute(positions, 3));
    merged.setAttribute("normal", new BufferAttribute(normals, 3));
    merged.setAttribute("color", new BufferAttribute(colors, 3));
    if (detailIndices) merged.userData["farIndexCount"] = totalIndices - detailIndices;
    if (uvs) merged.setAttribute("uv", new BufferAttribute(uvs, 2, true));
    if (surface) merged.setAttribute("aSurface", new BufferAttribute(surface, 2));
    merged.setIndex(new BufferAttribute(indices, 1));
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    markSharedGeometry(merged);
    mergedGeometries.push(merged);

    return {
      geometry: merged,
      material: targetMaterial,
      localMatrix: IDENTITY_MAT4,
      isRoofTint: false,
    };
  }

  function compactStaticSubMeshes(
    raw: readonly TemplateSubMesh[],
    matteMaterial: MeshStandardMaterial = mergedMatteMaterial,
    slot?: WorldModelSlot,
  ): TemplateSubMesh[] {
    const matte: TemplateSubMesh[] = [];
    const metallic: TemplateSubMesh[] = [];
    const pergolaFoliage: TemplateSubMesh[] = [];
    const passthrough: TemplateSubMesh[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i]!;
      const bucket = classifyMergeBucket(item.material, item.isRoofTint, slot);
      if (bucket === "matte") matte.push(item);
      else if (bucket === "metallic") metallic.push(item);
      else if (bucket === "pergolaFoliage") pergolaFoliage.push(item);
      else passthrough.push(item);
    }
    const result: TemplateSubMesh[] = [];
    const surfaces = matteMaterial === mergedBuildingMaterial && slot ? bakeBuildingSurface(raw, slot) : undefined;
    if (matte.length >= 2 || (surfaces && matte.length === 1)) {
      const atlasMaterial = surfaces ? paintedBuilding : matteMaterial === mergedMatteMaterial ? paintedStone : null;
      const painted = atlasMaterial && matte.every(({ geometry }) =>
        geometry.userData["storybook"] && geometry.hasAttribute("uv"));
      const material = painted ? atlasMaterial : matteMaterial;
      if (painted && !material.map) applyStorybookAtlas(material);
      result.push(mergeVertexColorBucket(matte, material, surfaces));
    } else result.push(...matte);
    if (metallic.length >= 2) result.push(mergeVertexColorBucket(metallic, mergedMetallicMaterial));
    else result.push(...metallic);
    if (pergolaFoliage.length >= 1) result.push(mergeVertexColorBucket(pergolaFoliage, mergedPergolaFoliageMaterial));
    result.push(...passthrough);
    return result;
  }

  function getTintedRoofMaterial(
    baseMat: MeshStandardMaterial,
    hex: number,
    roofStyle: RoofShaderStyle = "std",
  ): MeshStandardMaterial {
    const key = `${baseMat.uuid}:${hex}:${roofStyle}`;
    let cached = tintedMaterialCache.get(key);
    if (!cached) {
      cached = baseMat.clone();
      cached.color.setHex(hex);
      if (roofStyle === "awning") {
        applyPainterlyClothShader(cached, {
          mode: "awning",
          timeUniform: clothTimeUniform,
          weather: glbWeatherUniforms,
        });
      } else {
        cached.envMapIntensity = Math.max(cached.envMapIntensity, 0.75);
        if (roofStyle === "tile") {
          applyRoofTileShader(cached, glbWeatherUniforms);
        } else {
          applyRoofShingleShader(cached, glbWeatherUniforms);
        }
      }
      markSharedMaterial(cached);
      tintedMaterialCache.set(key, cached);
    }
    return cached;
  }

  function applySlotGeometryPolish(slot: WorldModelSlot, root: Object3D): void {
    if (
      slot === "mossy-boulder"
      || slot === "wildflower-cluster"
      || slot === "fern-cluster"
      || slot === "fallen-log"
      || slot === "reeds"
    ) {
      // 색과 흔들림을 정점에 구운 GLB는 모두 같은 유기물 재질로 그린다(드로우콜 +0).
      const paintedGeo = takePaintedGeometry(root);
      for (const ch of [...root.children]) {
        root.remove(ch);
        disposeFullTemplate(ch);
      }
      const useAtlas = paintedGeo.userData["storybook"] && paintedGeo.hasAttribute("uv");
      if (useAtlas && !paintedOrganic.map) applyStorybookAtlas(paintedOrganic);
      const smoothMesh = new Mesh(paintedGeo, useAtlas ? paintedOrganic : mergedOrganicPropMaterial);
      smoothMesh.name = `${slot}_painterly`;
      root.add(smoothMesh);
      return;
    }

    if (slot === "village-gate-stone") {
      // 원본 회색 석재를 밝은 석회암으로 올려, 테마 석재색(wallTintHex)이 곱해져도 어두워지지 않게 한다.
      root.traverse((child) => {
        if (child instanceof Mesh && child.material instanceof MeshStandardMaterial && child.material.name.startsWith("Stone")) {
          child.material.color.multiplyScalar(1.42);
        }
      });
      return;
    }

    if (slot === "district-tier1") {
      // Tier 1 캠프 텐트 주변 모닥불·통나무 벤치 파고듦 보정 + 하얀 팔각 바닥판(CampPad) 제거 + 천막 셰이더용 UV/유연도 보강
      const campfireNodes = new Set(["EmberCore", "Part_BarkDark", "Part_StoneDark", "Part_StoneMid"]);
      root.traverse((child) => {
        if (campfireNodes.has(child.name)) {
          child.position.x += 0.38;
          child.position.z += 0.26;
        } else if (child.name === "LogBench") {
          child.position.x += 0.18;
          child.position.y -= 0.015;
          child.position.z += 0.44;
        } else if (child.name === "CampPad") {
          child.visible = false;
        } else if (child instanceof Mesh && child.geometry) {
          const primaryMat = Array.isArray(child.material) ? child.material[0] : child.material;
          if (isRoofTintMaterial(primaryMat)) {
            ensurePlanarClothAttributes(child.geometry);
          }
        }
      });
      return;
    }

    if (slot === "district-tier1-b" || slot === "district-tier1-c") {
      // Tier 1 노점·포장마차의 하얀 팔각 판(StoneLight/StoneMid)을 제거하고 시장 천막을 회화풍 천 곡면으로 정비한다.
      root.updateMatrixWorld(true);
      root.traverse((child) => {
        if (child.name.endsWith("_StoneLight") || child.name.endsWith("_StoneMid")) {
          child.visible = false;
          return;
        }
        if (child !== root && child instanceof Mesh) {
          child.position.y -= 0.055;
        }
      });
      root.updateMatrixWorld(true);
      root.traverse((child) => {
        if (!(child instanceof Mesh) || !child.geometry) return;
        const primaryMat = Array.isArray(child.material) ? child.material[0] : child.material;
        if (!isRoofTintMaterial(primaryMat)) return;
        if (slot === "district-tier1-b") {
          const invMat = child.matrixWorld.clone().invert();
          const nextGeo = buildMarketAwningGeometry(invMat);
          child.geometry.dispose();
          child.geometry = nextGeo;
        } else {
          ensurePlanarClothAttributes(child.geometry);
        }
      });
      return;
    }

    if (slot === "district-tier3-c") {
      // Tier 3 온실 공방(`district-tier3-c`) 보정:
      // 1) GLB에 막힌 갈색 원판(4장)으로 구워져 2층 흰 건물 외벽을 관통·마차 지붕처럼 보이던 `TimberDark` 원판 삼각형을 제거(외곽 기둥·본채 목재 보존)
      // 2) `GlassAqua` 유리 온실은 본채 우측 벽(X=0.24)과 여유 간격(X>=0.46)을 두고 반투명 아쿠아 유리로 정렬
      // 3) `RoofTint` 온실 상단 용마루 빔을 보정된 유리 온실 정중앙 상단에 밀착 정렬
      const tmpV = new Vector3();
      root.updateMatrixWorld(true);
      root.traverse((child) => {
        if (!(child instanceof Mesh) || !child.geometry) return;
        if (child.name === "district-tier3-c_TimberDark") {
          const geo = child.geometry;
          const posAttr = geo.getAttribute("position");
          const idxAttr = geo.getIndex();
          if (posAttr && idxAttr) {
            const lm = child.matrixWorld;
            const kept: number[] = [];
            for (let k = 0; k < idxAttr.count; k += 3) {
              const ia = idxAttr.getX(k);
              const ib = idxAttr.getX(k + 1);
              const ic = idxAttr.getX(k + 2);
              let minX = Infinity;
              let maxX = -Infinity;
              let minY = Infinity;
              let maxY = -Infinity;
              let minZ = Infinity;
              let maxZ = -Infinity;
              for (const vi of [ia, ib, ic]) {
                tmpV.fromBufferAttribute(posAttr, vi).applyMatrix4(lm);
                if (tmpV.x < minX) minX = tmpV.x;
                if (tmpV.x > maxX) maxX = tmpV.x;
                if (tmpV.y < minY) minY = tmpV.y;
                if (tmpV.y > maxY) maxY = tmpV.y;
                if (tmpV.z < minZ) minZ = tmpV.z;
                if (tmpV.z > maxZ) maxZ = tmpV.z;
              }
              const isOuterPost = minX >= 1.90 && maxX <= 2.15 && minY <= 1.15 && maxY <= 2.60;
              const isBrokenDisk =
                !isOuterPost
                && minX >= 0.12
                && minY >= 1.44
                && maxY <= 3.48
                && minZ >= -1.40
                && maxZ <= 1.04
                && (maxZ - minZ) <= 0.15;
              if (!isBrokenDisk) {
                kept.push(ia, ib, ic);
              }
            }
            if (kept.length !== idxAttr.count) {
              const nextGeo = geo.clone();
              nextGeo.setIndex(kept);
              geo.dispose();
              child.geometry = nextGeo;
            }
          }
          return;
        }
        if (child.name === "district-tier3-c_GlassAqua") {
          child.position.x += 0.16;
          child.position.y -= 0.04;
          child.scale.x *= 0.86;
          child.scale.y *= 0.94;
          child.scale.z *= 0.96;
          if (child.material instanceof MeshStandardMaterial) {
            child.material.color.setHex(0x8bc6da);
            child.material.roughness = 0.18;
            child.material.metalness = 0.04;
            child.material.transparent = true;
            child.material.opacity = 0.44;
            child.material.depthWrite = false;
          }
          return;
        }
        if (child.name === "district-tier3-c_RoofTint") {
          const geo = child.geometry;
          const posAttr = geo.getAttribute("position");
          if (posAttr) {
            const lm = child.matrixWorld;
            const invLm = lm.clone().invert();
            let modified = false;
            const nextGeo = geo.clone();
            const nextPos = nextGeo.getAttribute("position");
            for (let vi = 0; vi < nextPos.count; vi += 1) {
              tmpV.fromBufferAttribute(nextPos, vi).applyMatrix4(lm);
              if (tmpV.x >= 0.90 && tmpV.y <= 3.60) {
                tmpV.x += 0.16;
                tmpV.y -= 0.14;
                tmpV.applyMatrix4(invLm);
                nextPos.setXYZ(vi, tmpV.x, tmpV.y, tmpV.z);
                modified = true;
              }
            }
            if (modified) {
              nextPos.needsUpdate = true;
              nextGeo.computeBoundingBox();
              nextGeo.computeBoundingSphere();
              geo.dispose();
              child.geometry = nextGeo;
            } else {
              nextGeo.dispose();
            }
          }
        }
      });
    }
  }

  function registerTemplateResources(
    slot: WorldModelSlot,
    root: Object3D,
    hasAnimations: boolean,
  ): LoadedTemplate {
    // 정규화 바운드는 원본 텐트/바닥판 기준을 유지해 소품 보정 후에도 스케일·중심이 흔들리지 않게 한다.
    root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(root);
    const size = new Vector3();
    const center = new Vector3();
    if (!box.isEmpty()) {
      box.getSize(size);
      box.getCenter(center);
    }
    const keepsOrigin = WAYSIDE_SLOTS.has(slot);

    applySlotGeometryPolish(slot, root);
    root.updateMatrixWorld(true);

    const rawEntries: { readonly mesh: Mesh; readonly sub: TemplateSubMesh }[] = [];
    const foundPivot: { node: Object3D | null } = { node: null };
    const preservedAnchors: { name: string; pos: Vector3 }[] = [];

    root.traverse((child) => {
      const lower = child.name.toLowerCase();
      if (lower.endsWith("_anchor") || lower === "smoke_anchor" || lower === "lamp_anchor") {
        const pos = new Vector3();
        child.getWorldPosition(pos);
        preservedAnchors.push({ name: child.name, pos });
      }
      if (!foundPivot.node && isBladePivotName(child.name)) {
        foundPivot.node = child;
      }
      if (!(child instanceof Mesh)) return;
      if (!child.visible) return;
      if (child.geometry) {
        markSharedGeometry(child.geometry);
      }
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if (!mat) continue;
        markSharedMaterial(mat);
        if (mat === mergedOrganicPropMaterial || mat === paintedOrganic) continue;
        if (mat instanceof MeshStandardMaterial) {
          if (mat.userData["storybook"] === true && !mat.map) {
            if (mat.userData["sprays"] === true) {
              applySpraysAtlas(mat);
              mat.onBeforeCompile = keepLeafNormals;
            } else {
              applyStorybookAtlas(mat);
            }
            // 아틀라스로 이미 합쳐진 무광 면에도 기존 눈·서리·받침 조명을 입힌다.
            if (mat.metalness < 0.35) {
              if (slot === "fishing-dock") {
                applyMatteSurfaceShader(mat, glbWeatherUniforms, deckFinish);
              } else if (slot === "trophy-statue") {
                applyMatteSurfaceShader(mat, glbWeatherUniforms, trophyFinish);
              } else if (slot === "campfire") {
                applyMatteSurfaceShader(mat, glbWeatherUniforms);
              }
            }
          }
          if (isWindowGlowMaterial(mat)) {
            mat.envMapIntensity = Math.max(mat.envMapIntensity, 0.75);
            windowGlowMaterials.add(mat);
            applyWindowGlowState(mat, lastNightFactor);
          } else if (isRoofSurfaceMaterial(mat, slot)) {
            const roofStyle = resolveRoofShaderStyle(slot);
            if (roofStyle === "awning") {
              applyPainterlyClothShader(mat, {
                mode: "awning",
                timeUniform: clothTimeUniform,
                weather: glbWeatherUniforms,
              });
            } else {
              mat.envMapIntensity = Math.max(mat.envMapIntensity, 0.75);
              if (roofStyle === "tile") {
                applyRoofTileShader(mat, glbWeatherUniforms);
              } else {
                applyRoofShingleShader(mat, glbWeatherUniforms, { canopySnow: slot === "parade-bell" });
              }
            }
          } else if (isAquaticFloraMaterial(mat, slot)) {
            mat.envMapIntensity = Math.max(mat.envMapIntensity, 0.62);
            applyAquaticFloraShader(mat, glbWeatherUniforms);
          } else {
            mat.envMapIntensity = Math.max(mat.envMapIntensity, 0.75);
          }
        }
      }
      // 단일 머티리얼 서브메시(또는 첫 머티리얼)를 인스탠싱 목록에 등록
      const primaryMat = Array.isArray(child.material) ? child.material[0] : child.material;
      if (child.geometry && primaryMat) {
        rawEntries.push({
          mesh: child,
          sub: {
            geometry: child.geometry,
            material: primaryMat,
            localMatrix: child.matrixWorld.clone(),
            isRoofTint: isRoofTintMaterial(primaryMat),
          },
        });
      }
    });

    const rawSubMeshes: TemplateSubMesh[] = rawEntries.map((e) => e.sub);

    function isDescendantOf(node: Object3D, ancestor: Object3D): boolean {
      let cur: Object3D | null = node;
      while (cur) {
        if (cur === ancestor) return true;
        cur = cur.parent;
      }
      return false;
    }

    let templateScene: Object3D = root;
    let subMeshes: readonly TemplateSubMesh[] = rawSubMeshes;

    if (!hasAnimations && (rawEntries.length >= 2 || VILLAGE_KIT_SLOTS.has(slot))) {
      const pivotNode = foundPivot.node;
      if (pivotNode) {
        // 풍차 등 `BladePivot` 보유 GLB: 정적 본체와 회전 날개 서브트리를 각각 버텍스 컬러 병합해
        // 실시간 날개 회전을 100% 보존하면서 드로우콜을 ~70% 절감한다.
        const pivotWorldInv = pivotNode.matrixWorld.clone().invert();
        const staticBodyRaw: TemplateSubMesh[] = [];
        const bladeRaw: TemplateSubMesh[] = [];
        for (let i = 0; i < rawEntries.length; i += 1) {
          const entry = rawEntries[i]!;
          if (isDescendantOf(entry.mesh, pivotNode)) {
            bladeRaw.push({
              ...entry.sub,
              localMatrix: new Matrix4().multiplyMatrices(pivotWorldInv, entry.sub.localMatrix),
            });
          } else {
            staticBodyRaw.push(entry.sub);
          }
        }

        const compactedStatic = staticBodyRaw.length >= 2
          ? compactStaticSubMeshes(staticBodyRaw, isBuildingSlot(slot) ? mergedBuildingMaterial : mergedMatteMaterial, slot)
          : staticBodyRaw;
        const compactedBlades = bladeRaw.length >= 2
          ? compactStaticSubMeshes(bladeRaw, mergedMatteMaterial, slot)
          : bladeRaw;

        if (compactedStatic.length + compactedBlades.length < rawEntries.length) {
          const compactRoot = new Group();
          compactRoot.name = `${slot}_compact`;
          for (let i = 0; i < compactedStatic.length; i += 1) {
            const sub = compactedStatic[i]!;
            const mesh = new Mesh(sub.geometry, sub.material);
            if (sub.localMatrix !== IDENTITY_MAT4) {
              mesh.applyMatrix4(sub.localMatrix);
            }
            compactRoot.add(mesh);
          }

          const pivotGroup = new Group();
          pivotGroup.name = pivotNode.name;
          pivotGroup.applyMatrix4(pivotNode.matrixWorld);
          for (let i = 0; i < compactedBlades.length; i += 1) {
            const sub = compactedBlades[i]!;
            const mesh = new Mesh(sub.geometry, sub.material);
            if (sub.localMatrix !== IDENTITY_MAT4) {
              mesh.applyMatrix4(sub.localMatrix);
            }
            pivotGroup.add(mesh);
          }
          compactRoot.add(pivotGroup);

          for (let i = 0; i < preservedAnchors.length; i += 1) {
            const a = preservedAnchors[i]!;
            const anchorNode = new Object3D();
            anchorNode.name = a.name;
            anchorNode.position.copy(a.pos);
            compactRoot.add(anchorNode);
          }

          const usedGeos = new Set<BufferGeometry>();
          const usedMats = new Set<Material>();
          for (const s of compactedStatic) {
            usedGeos.add(s.geometry);
            usedMats.add(s.material);
          }
          for (const s of compactedBlades) {
            usedGeos.add(s.geometry);
            usedMats.add(s.material);
          }
          for (let i = 0; i < rawSubMeshes.length; i += 1) {
            const raw = rawSubMeshes[i]!;
            if (!usedGeos.has(raw.geometry)) raw.geometry.dispose();
            if (!usedMats.has(raw.material)) raw.material.dispose();
          }

          templateScene = compactRoot;
          subMeshes = [
            ...compactedStatic,
            ...compactedBlades.map((sub) => ({
              ...sub,
              localMatrix: new Matrix4().multiplyMatrices(pivotNode.matrixWorld, sub.localMatrix),
            })),
          ];
        }
      } else {
        // 정적 GLB는 버텍스 컬러 버킷 병합으로 드로우콜을 ~75% 절감한다.
        // 마을 건물과 정문은 공용 건물 재질, 수변 식생은 겨울·야간 습지, 보행 목재 데크는 경량 서리 버킷을 적용한다.
        const targetMatteMaterial = isBuildingSlot(slot)
          ? mergedBuildingMaterial
          : slot === "trophy-statue"
            ? mergedTrophyStatueMaterial
            : slot === "lilypad"
              ? mergedAquaticFloraMaterial
              : isWalkableDeckSlot(slot)
                ? mergedDeckMatteMaterial
                : mergedMatteMaterial;
        const compacted = compactStaticSubMeshes(
          rawSubMeshes,
          targetMatteMaterial,
          slot,
        );
        subMeshes = compacted;
        if (compacted.length < rawSubMeshes.length || VILLAGE_KIT_SLOTS.has(slot)) {
          const compactRoot = new Group();
          compactRoot.name = `${slot}_compact`;
          for (let i = 0; i < compacted.length; i += 1) {
            const sub = compacted[i]!;
            const mesh = new Mesh(sub.geometry, sub.material);
            if (sub.localMatrix !== IDENTITY_MAT4) {
              mesh.applyMatrix4(sub.localMatrix);
            }
            compactRoot.add(mesh);
          }
          for (let i = 0; i < preservedAnchors.length; i += 1) {
            const a = preservedAnchors[i]!;
            const anchorNode = new Object3D();
            anchorNode.name = a.name;
            anchorNode.position.copy(a.pos);
            compactRoot.add(anchorNode);
          }
          // 병합된 원본 지오메트리·머티리얼은 더 이상 필요 없으므로 즉시 해제해 GPU 메모리를 절감한다.
          const usedGeos = new Set(compacted.map((s) => s.geometry));
          const usedMats = new Set(compacted.map((s) => s.material));
          for (let i = 0; i < rawSubMeshes.length; i += 1) {
            const raw = rawSubMeshes[i]!;
            if (!usedGeos.has(raw.geometry)) {
              raw.geometry.dispose();
            }
            if (!usedMats.has(raw.material)) {
              raw.material.dispose();
            }
          }
          templateScene = compactRoot;
        }
      }
    }

    return {
      scene: templateScene,
      animations: [],
      boundsMinY: keepsOrigin ? 0 : box.isEmpty() ? 0 : box.min.y,
      boundsCenterX: keepsOrigin ? 0 : box.isEmpty() ? 0 : center.x,
      boundsCenterZ: keepsOrigin ? 0 : box.isEmpty() ? 0 : center.z,
      boundsHeight: size.y,
      subMeshes,
    };
  }

  function loadTemplate(slot: WorldModelSlot, highPriority = false): Promise<LoadedTemplate | null> {
    const existing = cache.get(slot);
    if (existing) {
      if (highPriority) {
        for (let i = 0; i < pendingLoadQueue.length; i += 1) {
          const item = pendingLoadQueue[i]!;
          if (item.slot === slot && item.priority > 0) {
            item.priority = 0;
          }
        }
      }
      return existing;
    }
    const url = SLOT_URL_MAP.get(slot);
    if (!url) return Promise.resolve(null);

    const promise = new Promise<LoadedTemplate | null>((resolve) => {
      pendingLoadQueue.push({
        slot,
        url,
        priority: highPriority || PRIORITY_PLAZA_SLOTS.has(slot) ? 0 : 1,
        start: () => {
          if (disposed) {
            activeGlbLoads = Math.max(0, activeGlbLoads - 1);
            resolve(null);
            pumpLoadQueue();
            return;
          }
          loadGltf(url)
            .then((gltf) => {
              if (disposed) {
                disposeFullTemplate(gltf.scene);
                return null;
              }
              const anims = gltf.animations ?? [];
              const registered = registerTemplateResources(slot, gltf.scene, anims.length > 0);
              const entry: LoadedTemplate = {
                ...registered,
                animations: anims,
              };
              loadedTemplates.push(entry);
              readyTemplates.set(slot, entry);
              return entry;
            })
            .catch((error: unknown) => {
              if (disposed) return null;
              console.warn(`[the-world] Failed to load custom GLB for slot "${slot}":`, error);
              return null;
            })
            .then((result) => {
              activeGlbLoads = Math.max(0, activeGlbLoads - 1);
              resolve(result);
              pumpLoadQueue();
            });
        },
      });
      pumpLoadQueue();
      schedulePrefetch();
    });

    cache.set(slot, promise);
    return promise;
  }

  function prepareClonedInstance(
    template: LoadedTemplate,
    opts: {
      readonly slot: WorldModelSlot;
      readonly targetHeight?: number | undefined;
      readonly scale: number;
      readonly roofTintHex?: number | undefined;
      readonly castShadow: boolean;
      readonly receiveShadow: boolean;
    },
  ): WorldModelInstance {
    const cloned = cloneSkeleton(template.scene);
    const root = new Group();
    root.add(cloned);

    let normScale = opts.scale;
    if (opts.targetHeight !== undefined && template.boundsHeight > 0.001) {
      normScale = (opts.targetHeight / template.boundsHeight) * opts.scale;
    }
    cloned.scale.multiplyScalar(normScale);
    cloned.position.set(
      -template.boundsCenterX * normScale,
      -template.boundsMinY * normScale,
      -template.boundsCenterZ * normScale,
    );

    root.updateMatrixWorld(true);

    const anchors: Record<string, Vector3> = {};
    let bladePivot: Object3D | null = null;
    const roofStyle = resolveRoofShaderStyle(opts.slot);

    // 한 채뿐인 건물(길드홀)도 1개짜리 인스턴스로 그려 마을 건물과 같은 프로그램을 쓴다.
    const buildingShells: Mesh[] = [];
    cloned.traverse((child) => {
      if (child instanceof Mesh && (child.material === mergedBuildingMaterial || child.material === paintedBuilding)) buildingShells.push(child);
    });
    for (const shell of buildingShells) {
      const inst = new InstancedMesh(shell.geometry, shell.material, 1);
      inst.name = shell.name;
      inst.setMatrixAt(0, IDENTITY_MAT4);
      inst.setColorAt(0, WHITE_COLOR);
      inst.position.copy(shell.position);
      inst.quaternion.copy(shell.quaternion);
      inst.scale.copy(shell.scale);
      shell.parent?.add(inst);
      shell.removeFromParent();
    }

    // 동상과 상자는 단독 복제본으로도 선다. 같은 복제본의 부품들은 거리 계산을 공유한다.
    let close = true;
    let lastFrame = -1;
    cloned.traverse((child) => {
      if (child instanceof Mesh) {
        const geometry = child.geometry;
        const far = geometry.userData["farIndexCount"];
        if (typeof far === "number" && far > 0 && far % 3 === 0 && far < (geometry.index?.count ?? 0)) {
          // 인스턴스와 같은 지오메트리이므로 단독 그리기가 끝나면 원래 범위를 복구한다.
          let previous = Infinity;
          child.onBeforeRender = (renderer, _scene, camera) => {
            if (lastFrame !== renderer.info.render.frame) {
              lastFrame = renderer.info.render.frame;
              const anchor = root.matrixWorld.elements;
              const eye = camera.matrixWorld.elements;
              const dx = anchor[12]! - eye[12]!;
              const dz = anchor[14]! - eye[14]!;
              close = dx * dx + dz * dz < (close ? 34 * 34 : 30 * 30);
            }
            previous = geometry.drawRange.count;
            geometry.setDrawRange(0, close ? Infinity : far);
          };
          child.onAfterRender = () => geometry.setDrawRange(0, previous);
        }
        child.castShadow = opts.castShadow;
        child.receiveShadow = opts.receiveShadow;
        if (opts.roofTintHex !== undefined) {
          if (Array.isArray(child.material)) {
            child.material = child.material.map((m) =>
              isRoofTintMaterial(m) ? getTintedRoofMaterial(m, opts.roofTintHex!, roofStyle) : m,
            );
          } else if (isRoofTintMaterial(child.material)) {
            child.material = getTintedRoofMaterial(child.material, opts.roofTintHex, roofStyle);
          }
        }
      }
      const lower = child.name.toLowerCase();
      if (lower.endsWith("_anchor") || lower === "smoke_anchor" || lower === "lamp_anchor") {
        const world = new Vector3();
        child.getWorldPosition(world);
        anchors[lower] = world;
      }
      if (!bladePivot && isBladePivotName(child.name)) {
        bladePivot = child;
      }
    });

    let mixer: AnimationMixer | null = null;
    if (template.animations.length > 0) {
      mixer = new AnimationMixer(cloned);
      for (const clip of template.animations) {
        mixer.clipAction(clip).play();
      }
    }

    return { root, anchors, bladePivot, mixer };
  }

  function buildInstancedMeshes(
    template: LoadedTemplate,
    opts: MountInstancedSlotOptions,
  ): InstancedMesh[] {
    const count = opts.transforms.length;
    if (count === 0 || template.subMeshes.length === 0) return [];

    const baseScale = opts.scale ?? 1;
    const normScale =
      opts.targetHeight !== undefined && template.boundsHeight > 0.001
        ? (opts.targetHeight / template.boundsHeight) * baseScale
        : baseScale;
    const castShadow = opts.castShadow ?? true;
    const receiveShadow = opts.receiveShadow ?? true;

    TMP_NORM_MAT.makeScale(normScale, normScale, normScale);
    if (!opts.preserveOrigin) {
      TMP_TRANS_MAT.makeTranslation(-template.boundsCenterX, -template.boundsMinY, -template.boundsCenterZ);
      TMP_NORM_MAT.multiply(TMP_TRANS_MAT);
    }

    // 공간 청크 분할(chunkSize 지정 시): 넓은 176m 맵에서 프러스텀·거리 LOD·그림자 컷을 청크 단위로 적용한다.
    // 소수 인스턴스(count < 20)는 단일 InstancedMesh로 유지하고, 1~2개짜리 희소 셀은 인접 셀로 병합해 드로우콜 폭발을 방지한다.
    const groups: (readonly InstancedSlotTransform[])[] = [];
    if (opts.chunkSize && opts.chunkSize > 0 && count >= 20) {
      const invChunk = 1 / opts.chunkSize;
      const cellMap = new Map<string, InstancedSlotTransform[]>();
      for (let i = 0; i < count; i += 1) {
        const tf = opts.transforms[i]!;
        const key = `${Math.floor(tf.x * invChunk)},${Math.floor(tf.z * invChunk)}`;
        let list = cellMap.get(key);
        if (!list) {
          list = [];
          cellMap.set(key, list);
        }
        list.push(tf);
      }
      const dense: { list: InstancedSlotTransform[]; cx: number; cz: number }[] = [];
      const sparse: InstancedSlotTransform[] = [];
      for (const list of cellMap.values()) {
        if (list.length >= 3) {
          let sx = 0;
          let sz = 0;
          for (let i = 0; i < list.length; i += 1) {
            sx += list[i]!.x;
            sz += list[i]!.z;
          }
          dense.push({ list, cx: sx / list.length, cz: sz / list.length });
        } else {
          for (let i = 0; i < list.length; i += 1) sparse.push(list[i]!);
        }
      }
      if (dense.length === 0) {
        groups.push(opts.transforms);
      } else {
        for (let si = 0; si < sparse.length; si += 1) {
          const tf = sparse[si]!;
          let bestIdx = 0;
          let bestD2 = Number.POSITIVE_INFINITY;
          for (let di = 0; di < dense.length; di += 1) {
            const d = dense[di]!;
            const dx = tf.x - d.cx;
            const dz = tf.z - d.cz;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestIdx = di;
            }
          }
          dense[bestIdx]!.list.push(tf);
        }
        for (let di = 0; di < dense.length; di += 1) {
          groups.push(dense[di]!.list);
        }
      }
    } else {
      groups.push(opts.transforms);
    }

    const meshes: InstancedMesh[] = [];

    for (let gi = 0; gi < groups.length; gi += 1) {
      const groupTransforms = groups[gi]!;
      const gCount = groupTransforms.length;
      const hasPerInstanceTint = groupTransforms.some((t) => t.roofTintHex !== undefined);
      const hasInstanceMeta = groupTransforms.some((t) => t.userData !== undefined);
      const instanceMeta = hasInstanceMeta ? groupTransforms.map((t) => t.userData ?? null) : null;

      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < gCount; i += 1) {
        const tf = groupTransforms[i]!;
        if (tf.x < minX) minX = tf.x;
        if (tf.x > maxX) maxX = tf.x;
        if (tf.z < minZ) minZ = tf.z;
        if (tf.z > maxZ) maxZ = tf.z;
      }
      const chunkCenterX = (minX + maxX) * 0.5;
      const chunkCenterZ = (minZ + maxZ) * 0.5;
      const chunkRadius = Math.hypot((maxX - minX) * 0.5, (maxZ - minZ) * 0.5) + 4.0;

      for (const sub of template.subMeshes) {
        // 모든 인스턴스가 동일 틴트색만 쓰면 캐시된 틴트 머티리얼로, 인스턴스별 색이 다르면 base 화이트 + setColorAt 사용
        let mat: Material = sub.material;
        let useInstanceColor = false;
        if (sub.isRoofTint && sub.material instanceof MeshStandardMaterial) {
          const roofStyle = resolveRoofShaderStyle(opts.slot);
          if (hasPerInstanceTint || roofStyle === "awning") {
            // instanceColor와 곱해지도록 중립 화이트 베이스(0xffffff)를 캐시해 사용한다(천막·깃발 단일 WebGL 프로그램 공유).
            mat = getTintedRoofMaterial(sub.material, 0xffffff, roofStyle);
            useInstanceColor = true;
          } else if (opts.colorTintHex !== undefined) {
            mat = getTintedRoofMaterial(sub.material, opts.colorTintHex, roofStyle);
          }
        }
        // 건물 재질은 항상 인스턴스 색을 써서 프로그램 하나만 만든다.
        const useWallTint = mat === mergedBuildingMaterial || mat === paintedBuilding;

        const inst = new InstancedMesh(sub.geometry, mat, gCount);
        const effCastShadow = castShadow && !(mat instanceof MeshStandardMaterial && mat.transparent);
        inst.castShadow = effCastShadow;
        inst.receiveShadow = receiveShadow;
        inst.userData["slot"] = opts.slot;
        inst.userData["baseCastShadow"] = effCastShadow;
        inst.userData["chunkCenterX"] = chunkCenterX;
        inst.userData["chunkCenterZ"] = chunkCenterZ;
        inst.userData["chunkRadius"] = chunkRadius;
        if (instanceMeta) {
          inst.userData["instanceMeta"] = instanceMeta;
        }

        const subNormMat = new Matrix4().multiplyMatrices(TMP_NORM_MAT, sub.localMatrix);

        for (let i = 0; i < gCount; i += 1) {
          const tf = groupTransforms[i]!;
          const s = tf.scale ?? 1;
          TMP_POS.set(tf.x, tf.y, tf.z);
          TMP_EULER.set(tf.pitch ?? 0, tf.rotationY ?? 0, 0, "YXZ");
          TMP_QUAT.setFromEuler(TMP_EULER);
          TMP_SCALE.set((tf.scaleX ?? 1) * s, (tf.scaleY ?? 1) * s, (tf.scaleZ ?? 1) * s);
          TMP_INST_MAT.compose(TMP_POS, TMP_QUAT, TMP_SCALE);
          TMP_FINAL_MAT.multiplyMatrices(TMP_INST_MAT, subNormMat);
          inst.setMatrixAt(i, TMP_FINAL_MAT);

          if (useInstanceColor) {
            const hex = tf.roofTintHex ?? opts.colorTintHex;
            if (hex !== undefined) {
              TMP_COLOR.setHex(hex);
              inst.setColorAt(i, TMP_COLOR);
            } else {
              inst.setColorAt(i, WHITE_COLOR);
            }
          } else if (useWallTint) {
            inst.setColorAt(i, tf.wallTintHex === undefined ? WHITE_COLOR : TMP_COLOR.setHex(tf.wallTintHex));
          }
        }

        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.computeBoundingSphere();
        meshes.push(inst);
      }
    }

    return meshes;
  }

  function loadSlotGeometry(
    slot: WorldModelSlot,
    options?: LoadSlotGeometryOptions,
  ): Promise<BufferGeometry | null> {
    if (!SLOT_URL_MAP.has(slot)) return Promise.resolve(null);
    const key = `${slot}:${options?.targetHeight ?? ""}:${options?.scale ?? 1}`;
    const existing = extractedGeometries.get(key);
    if (existing) return existing;

    const promise = loadTemplate(slot).then((template) => {
      if (disposed || !template) return null;
      const geo = extractMergedSlotGeometry(template, options);
      if (geo) ownedExtractedGeos.push(geo);
      return geo;
    });
    extractedGeometries.set(key, promise);
    return promise;
  }

  return {
    hasCustomModel(slot) {
      return SLOT_URL_MAP.has(slot);
    },
    mountSlot({
      slot,
      container,
      mountFallback,
      targetHeight,
      scale = 1,
      roofTintHex,
      castShadow = true,
      receiveShadow = true,
      requiredForInitialReveal = false,
      onMounted,
      onUnavailable,
    }) {
      const cloneOptions = { slot, targetHeight, scale, roofTintHex, castShadow, receiveShadow };
      const show = (instance: WorldModelInstance): void => {
        instance.root.visible = true;
        if (instance.mixer) activeMixers.add(instance.mixer);
        options?.onAssetMounted?.(instance.root);
        onMounted?.(instance);
      };

      const ready = readyTemplates.get(slot);
      if (ready) {
        const instance = prepareClonedInstance(ready, cloneOptions);
        const meshes = meshesOf(instance.root);
        if (isCompiled(meshes)) {
          container.add(instance.root);
          show(instance);
          return;
        }
        disposeInstances(meshes);
      }

      const fallbackGroup = new Group();
      mountFallback(fallbackGroup);
      container.add(fallbackGroup);

      if (!SLOT_URL_MAP.has(slot)) {
        onUnavailable?.();
        return;
      }

      const markInitialDone = requiredForInitialReveal ? registerInitialRequiredTask() : null;
      const mountPriority = requiredForInitialReveal ? 0 : undefined;

      void loadTemplate(slot, requiredForInitialReveal).then((template) => {
        if (disposed || !isContainerAttached(container)) {
          markInitialDone?.();
          return;
        }
        if (!template) {
          onUnavailable?.();
          markInitialDone?.();
          return;
        }
        enqueueProgressiveMount(slot, () => {
          if (disposed || !isContainerAttached(container)) {
            markInitialDone?.();
            return;
          }
          const instance = prepareClonedInstance(template, cloneOptions);
          const revealInstance = (): void => {
            if (disposed || !isContainerAttached(container)) {
              markInitialDone?.();
              return;
            }
            container.remove(fallbackGroup);
            disposeNonSharedTree(fallbackGroup);
            show(instance);
            markInitialDone?.();
          };
          if (options?.compileObject) {
            // 비동기 셰이더 컴파일 완료 전까지 fallback을 유지하고 GLB는 숨겨
            // tick()의 동기 GetProgramiv(ACTIVE_UNIFORMS) 스파이크를 차단한다.
            instance.root.visible = false;
            container.add(instance.root);
            void enqueueCompileObject(instance.root).finally(() => {
              markCompiled(meshesOf(instance.root));
              if (disposed || !isContainerAttached(container)) {
                markInitialDone?.();
                return;
              }
              enqueueProgressiveMount(slot, revealInstance, -1);
            });
          } else {
            container.add(instance.root);
            revealInstance();
          }
        }, mountPriority);
      });
    },
    mountInstancedSlot(opts) {
      if (opts.transforms.length === 0) return;

      const show = (meshes: readonly InstancedMesh[]): void => {
        for (const m of meshes) {
          m.visible = true;
          options?.onAssetMounted?.(m);
        }
        opts.onMounted?.(meshes);
      };

      const ready = readyTemplates.get(opts.slot);
      if (ready) {
        const meshes = buildInstancedMeshes(ready, opts);
        if (isCompiled(meshes)) {
          for (const m of meshes) opts.container.add(m);
          show(meshes);
          return;
        }
        disposeInstances(meshes);
      }

      let fallbackGroup: Group | null = null;
      if (opts.mountFallback) {
        fallbackGroup = new Group();
        opts.mountFallback(fallbackGroup);
        opts.container.add(fallbackGroup);
      }

      if (!SLOT_URL_MAP.has(opts.slot)) return;

      const required = opts.requiredForInitialReveal === true;
      const markInitialDone = required ? registerInitialRequiredTask() : null;
      const mountPriority = required ? 0 : undefined;

      void loadTemplate(opts.slot, required).then((template) => {
        if (disposed || !template || !isContainerAttached(opts.container)) {
          markInitialDone?.();
          return;
        }
        enqueueProgressiveMount(opts.slot, () => {
          if (disposed || !isContainerAttached(opts.container)) {
            markInitialDone?.();
            return;
          }
          const meshes = buildInstancedMeshes(template, opts);
          const revealMeshes = (): void => {
            if (disposed || !isContainerAttached(opts.container)) {
              markInitialDone?.();
              return;
            }
            if (fallbackGroup) {
              opts.container.remove(fallbackGroup);
              disposeNonSharedTree(fallbackGroup);
              fallbackGroup = null;
            }
            show(meshes);
            markInitialDone?.();
          };
          if (options?.compileObject && meshes.length > 0) {
            for (const m of meshes) {
              m.visible = false;
              opts.container.add(m);
            }
            void compileVariants(meshes).finally(() => {
              if (disposed || !isContainerAttached(opts.container)) {
                markInitialDone?.();
                return;
              }
              enqueueProgressiveMount(opts.slot, revealMeshes, -1);
            });
          } else {
            for (const m of meshes) {
              opts.container.add(m);
            }
            revealMeshes();
          }
        }, mountPriority);
      });
    },
    loadSlotGeometry,
    loadFirstMeshGeometry: loadSlotGeometry,
    setNightFactor(nightFactor) {
      if (Math.abs(nightFactor - lastNightFactor) < 0.004) return;
      lastNightFactor = nightFactor;
      glbWeatherUniforms.uNight.value = nightFactor;
      for (const mat of windowGlowMaterials) {
        applyWindowGlowState(mat, nightFactor);
      }
    },
    setSnowFactor(snowFactor) {
      const clamped = Math.max(0, Math.min(1, Number.isFinite(snowFactor) ? snowFactor : 0));
      glbWeatherUniforms.uSnow.value = clamped;
    },
    prewarmSlots(slots) {
      if (!bootReady) {
        for (const slot of slots) {
          if (SLOT_URL_MAP.has(slot) && !deferredPrewarmSlots.includes(slot)) {
            deferredPrewarmSlots.push(slot);
          }
        }
        return;
      }
      for (const slot of slots) {
        if (!SLOT_URL_MAP.has(slot)) continue;
        void loadTemplate(slot).then((template) => {
          if (disposed || !template) return;
          // mountSlot 기본값(castShadow/receiveShadow = true)과 동일한 셰이더 변형을 예열한다.
          template.scene.traverse((child) => {
            if (child instanceof Mesh) {
              child.castShadow = true;
              child.receiveShadow = true;
            }
          });
          if (options?.compileObject) {
            void enqueueCompileObject(template.scene);
          } else {
            options?.onAssetMounted?.(template.scene);
          }
        });
      }
    },
    async prewarmInstancedSlots(mounts) {
      for (const { slot, castShadow, receiveShadow, roofTinted } of mounts) {
        if (disposed || !SLOT_URL_MAP.has(slot)) continue;
        const template = await loadTemplate(slot);
        if (disposed || !template) continue;
        const transform: InstancedSlotTransform = { x: 0, y: 0, z: 0, ...(roofTinted ? { roofTintHex: 0xffffff } : {}) };
        const meshes = buildInstancedMeshes(template, {
          slot, castShadow, receiveShadow, container: new Group(), transforms: [transform],
        });
        if (!isCompiled(meshes)) await compileVariants(meshes);
        disposeInstances(meshes);
      }
    },
    notifyBootReady() {
      if (disposed || bootReady) return;
      bootReady = true;
      pumpLoadQueue();
      scheduleMountDrain();
      if (deferredPrewarmSlots.length > 0) {
        const toWarm = deferredPrewarmSlots.splice(0, deferredPrewarmSlots.length);
        this.prewarmSlots(toWarm);
      }
    },
    waitForInitialAssets(onProgress, timeoutMs = 5_000) {
      if (disposed || initialAssetsTotal === 0 || initialAssetsDone >= initialAssetsTotal) {
        onProgress?.(initialAssetsDone, initialAssetsTotal);
        return Promise.resolve();
      }
      initialFastDrainActive = true;
      onProgress?.(initialAssetsDone, initialAssetsTotal);
      pumpLoadQueue();
      scheduleMountDrain();
      return new Promise<void>((resolve) => {
        let done = false;
        let timerId: number | null = null;
        const finish = () => {
          if (done) return;
          done = true;
          if (timerId !== null && typeof window !== "undefined") {
            window.clearTimeout(timerId);
            timerId = null;
          }
          if (onProgress) initialAssetProgressListeners.delete(onProgress);
          initialFastDrainActive = false;
          resolve();
        };
        if (onProgress) initialAssetProgressListeners.add(onProgress);
        initialAssetWaiters.push(finish);
        if (timeoutMs > 0 && typeof window !== "undefined") {
          timerId = window.setTimeout(finish, timeoutMs);
        }
      });
    },
    update(dt) {
      clothTimeUniform.value += dt;
      for (const mixer of activeMixers) {
        mixer.update(dt);
      }
    },
    clearActiveMixers() {
      for (const mixer of activeMixers) {
        mixer.stopAllAction();
      }
      activeMixers.clear();
    },
    dispose() {
      disposed = true;
      prefetcher.abort();
      prefetchedFiles.clear();
      resolveInitialAssetWaiters();
      initialAssetProgressListeners.clear();
      pendingLoadQueue.length = 0;
      pendingMountQueue.length = 0;
      while (pendingCompileQueue.length > 0) {
        pendingCompileQueue.shift()!.resolve();
      }
      deferredPrewarmSlots.length = 0;
      if (compilePumpRafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(compilePumpRafId);
        compilePumpRafId = null;
      }
      if (mountDrainRafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(mountDrainRafId);
        mountDrainRafId = null;
      }
      for (const mixer of activeMixers) {
        mixer.stopAllAction();
      }
      activeMixers.clear();
      windowGlowMaterials.clear();
      for (const mat of tintedMaterialCache.values()) {
        mat.dispose();
      }
      tintedMaterialCache.clear();
      for (const geo of mergedGeometries) {
        geo.dispose();
      }
      mergedGeometries.length = 0;
      mergedOrganicPropMaterial.dispose();
      paintedOrganic.dispose();
      paintedStone.dispose();
      mergedMatteMaterial.dispose();
      mergedDeckMatteMaterial.dispose();
      mergedAquaticFloraMaterial.dispose();
      mergedPergolaFoliageMaterial.dispose();
      mergedBuildingMaterial.dispose();
      paintedBuilding.dispose();
      mergedTrophyStatueMaterial.dispose();
      mergedMetallicMaterial.dispose();
      for (const geo of ownedExtractedGeos) {
        geo.dispose();
      }
      ownedExtractedGeos.length = 0;
      extractedGeometries.clear();
      for (const tpl of loadedTemplates) {
        disposeFullTemplate(tpl.scene);
      }
      loadedTemplates.length = 0;
      readyTemplates.clear();
      compiledVariants.clear();
      cache.clear();
    },
  };
}
