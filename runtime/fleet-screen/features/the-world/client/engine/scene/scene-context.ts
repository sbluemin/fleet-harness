/** 씬 모듈이 공유하는 컨텍스트. 모듈마다 자기 칸을 하나씩 갖고, 다른 모듈의 값은 그 칸을 거쳐 읽는다. */

import {
  type BufferGeometry,
  Color,
  Euler,
  Group,
  Matrix4,
  type Object3D,
  Quaternion,
  type Scene,
  Vector3,
  Vector4,
} from "three";

import type {
  WorldGraphicsQuality,
  WorldVillageSpec,
  WorldWeatherMode,
  WorldZoneSpec,
} from "../../../shared/world-types.js";
import type { UnitGeometryKey } from "../instanced-buckets.js";
import { createSightFadeUniforms, type SightFadeUniforms } from "../meadow-shaders.js";
import { createMeadowTexturePack, type MeadowTexturePack } from "../meadow-textures.js";
import { WORLD_REGIONS } from "../regions/index.js";
import { createRegionField } from "../regions/region-field.js";
import { createWorldAssetRegistry, type WorldAssetRegistry } from "../world-asset-registry.js";
import { createWorldNavGrid, type WorldNavGrid } from "../world-nav-grid.js";
import { WORLD_PLAY_RADIUS } from "../world-scale.js";
import type { AmbientState } from "./scene-ambient.js";
import type { ArchitectureState } from "./scene-architecture.js";
import type { CustomizerState } from "./scene-customizer-clearance.js";
import type { DynamicLayersState } from "./scene-dynamic-layers.js";
import type { FaunaState } from "./scene-fauna.js";
import type { FlowerbedsState } from "./scene-flowerbeds.js";
import type { HighlightState } from "./scene-highlight.js";
import type { LandmarksState } from "./scene-landmarks.js";
import type { LiveStatusState } from "./scene-live-status.js";
import type { LodState } from "./scene-lod.js";
import type { MaterialsState } from "./scene-materials.js";
import type { PlazaState } from "./scene-plaza.js";
import type { PondState } from "./scene-pond.js";
import type { RangeState } from "./scene-instance-range.js";
import type { PropBatchesState } from "./scene-prop-batches.js";
import type { RegionsState } from "./scene-regions.js";
import type { RoadsState } from "./scene-roads.js";
import type { SightCullingState } from "./scene-sight-culling.js";
import { markSightDirty } from "./scene-sight-culling.js";
import type { SignageState } from "./scene-signage.js";
import type { SpatialState } from "./scene-spatial.js";
import type { TerrainState } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";
import type { VegetationState } from "./scene-vegetation.js";
import type { WaterState } from "./scene-water.js";
import type { WildlifeState } from "./scene-wildlife.js";

export interface CoreState {
  scene: Scene;
  options: {
      readonly onAssetMounted?: (object: Object3D) => void;
      readonly compileObject?: (object: Object3D) => Promise<void>;
      readonly isBootReady?: () => boolean;
      readonly isReducedMotion?: () => boolean;
    } | undefined;
  root: Group;
  dynamicWorldGroup: Group;
  dynamicOutpostGroup: Group;
  dynamicTrophyGroup: Group;
  textures: MeadowTexturePack;
  sightFadeUniforms: SightFadeUniforms;
  assetRegistry: WorldAssetRegistry;
  windTimeUniform: { value: number; };
  meadowNightUniform: { value: number; };
  meadowSnowUniform: { value: number; };
  meadowSunsetUniform: { value: number; };
  meadowAtmoColorUniform: { value: Color; };
  meadowAtmoHighColorUniform: { value: Color; };
  customizerClearSegUniform: { value: Vector4; };
  customizerClearActiveUniform: { value: number; };
  unitGeos: Readonly<Record<UnitGeometryKey, BufferGeometry>>;
  currentWeather: WorldWeatherMode;
  rainStrength: number;
  snowStrength: number;
  disposed: boolean;
  currentSignature: string;
  currentZones: readonly WorldZoneSpec[];
  currentVillages: readonly WorldVillageSpec[];
  statusColorScratch: Color;
  animMat: Matrix4;
  animFinalMat: Matrix4;
  animPos: Vector3;
  animEuler: Euler;
  animQuat: Quaternion;
  animScale: Vector3;
  animSpinQuat: Quaternion;
  zAxisVec: Vector3;
  currentGraphicsQuality: WorldGraphicsQuality;
  navGrid: WorldNavGrid;
  sceneFrame: SceneFrame;
}

/** 모듈별 칸. 칸 안의 값은 init*State()와 setup*()이 호출 순서대로 채운다. */
export interface SceneContext {
  readonly core: CoreState;
  readonly materials: MaterialsState;
  readonly signage: SignageState;
  readonly terrain: TerrainState;
  readonly spatial: SpatialState;
  readonly roads: RoadsState;
  readonly water: WaterState;
  readonly pond: PondState;
  readonly vegetation: VegetationState;
  readonly flowerbeds: FlowerbedsState;
  readonly architecture: ArchitectureState;
  readonly plaza: PlazaState;
  readonly landmarks: LandmarksState;
  readonly dynamicLayers: DynamicLayersState;
  readonly propBatches: PropBatchesState;
  readonly sightCulling: SightCullingState;
  readonly live: LiveStatusState;
  readonly highlight: HighlightState;
  readonly ambient: AmbientState;
  readonly wildlife: WildlifeState;
  readonly fauna: FaunaState;
  readonly customizer: CustomizerState;
  readonly regions: RegionsState;
  readonly lod: LodState;
  readonly range: RangeState;
}

export function createSceneContext(
  scene: Scene,
  options?: {
    readonly onAssetMounted?: (object: Object3D) => void;
    readonly compileObject?: (object: Object3D) => Promise<void>;
    readonly isBootReady?: () => boolean;
    readonly isReducedMotion?: () => boolean;
  },
): SceneContext {
  return {
    core: { scene, options } as CoreState,
    materials: {} as MaterialsState,
    signage: {} as SignageState,
    terrain: {} as TerrainState,
    spatial: {} as SpatialState,
    roads: {} as RoadsState,
    water: {} as WaterState,
    pond: {} as PondState,
    vegetation: {} as VegetationState,
    flowerbeds: {} as FlowerbedsState,
    architecture: {} as ArchitectureState,
    plaza: {} as PlazaState,
    landmarks: {} as LandmarksState,
    dynamicLayers: {} as DynamicLayersState,
    propBatches: {} as PropBatchesState,
    sightCulling: {} as SightCullingState,
    live: {} as LiveStatusState,
    highlight: {} as HighlightState,
    ambient: {} as AmbientState,
    wildlife: {} as WildlifeState,
    fauna: {} as FaunaState,
    customizer: {} as CustomizerState,
    regions: {} as RegionsState,
    lod: {} as LodState,
    range: {} as RangeState,
  };
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initCoreState(ctx: SceneContext): void {
  ctx.core.windTimeUniform = { value: 0 };
  ctx.core.meadowNightUniform = { value: 0 };
  ctx.core.meadowSnowUniform = { value: 0 };
  ctx.core.meadowSunsetUniform = { value: 0 };
  ctx.core.meadowAtmoColorUniform = { value: new Color(0xcce6f2) };
  ctx.core.meadowAtmoHighColorUniform = { value: new Color(0xd8eef9) };
  ctx.core.customizerClearSegUniform = { value: new Vector4(0, 0, 0, 0) };
  ctx.core.customizerClearActiveUniform = { value: 0 };
  ctx.core.currentWeather = "clear";
  ctx.core.rainStrength = 0;
  ctx.core.snowStrength = 0;
  ctx.core.disposed = false;
  ctx.core.currentSignature = "";
  ctx.core.currentZones = [];
  ctx.core.currentVillages = [];
  ctx.core.statusColorScratch = new Color();
  // rAF 제로 할당 스크래치 변수
  ctx.core.animMat = new Matrix4();
  ctx.core.animFinalMat = new Matrix4();
  ctx.core.animPos = new Vector3();
  ctx.core.animEuler = new Euler();
  ctx.core.animQuat = new Quaternion();
  ctx.core.animScale = new Vector3();
  ctx.core.animSpinQuat = new Quaternion();
  ctx.core.zAxisVec = new Vector3(0, 0, 1);
  ctx.core.currentGraphicsQuality = "auto";
  // 매 프레임 재사용하는 입력 묶음(0-GC)
  ctx.core.sceneFrame = {} as SceneFrame;
}

/** 루트 그룹과 텍스처·에셋 레지스트리를 만든다. */
export function setupSceneRoot(ctx: SceneContext): void {
  const { options } = ctx.core;
  const root = (ctx.core.root = new Group());
  const dynamicWorldGroup = (ctx.core.dynamicWorldGroup = new Group());
  root.add(dynamicWorldGroup);
  const dynamicOutpostGroup = (ctx.core.dynamicOutpostGroup = new Group());
  dynamicOutpostGroup.name = "meadow-dynamic-outposts";
  root.add(dynamicOutpostGroup);
  const dynamicTrophyGroup = (ctx.core.dynamicTrophyGroup = new Group());
  dynamicTrophyGroup.name = "meadow-dynamic-trophies";
  root.add(dynamicTrophyGroup);

  ctx.regions.regionField = createRegionField(WORLD_REGIONS, WORLD_PLAY_RADIUS);

  ctx.core.textures = createMeadowTexturePack();
  ctx.core.sightFadeUniforms = createSightFadeUniforms();
  const assetRegistry = (ctx.core.assetRegistry = createWorldAssetRegistry({
    ...options,
    onAssetMounted: (object) => {
      markSightDirty(ctx);
      options?.onAssetMounted?.(object);
    },
  }));
  assetRegistry.prewarmSlots(["trophy-statue", "streetlamp", "lantern-arch"]);
}

/** 길찾기 격자를 만들고 루트를 장면에 붙인다. */
export function mountSceneRoot(ctx: SceneContext): void {
  const { dynamicWorldGroup, root, scene } = ctx.core;
  const { brookMesh } = ctx.water;
  const { pondWaterMesh } = ctx.pond;
  ctx.core.navGrid = createWorldNavGrid();

  root.matrixAutoUpdate = false;
  root.updateMatrix();
  dynamicWorldGroup.matrixAutoUpdate = false;
  dynamicWorldGroup.updateMatrix();
  brookMesh.matrixAutoUpdate = false;
  brookMesh.updateMatrix();
  brookMesh.updateMatrixWorld(true);
  // rebuildWorld()가 평탄화된 광장 높이로 position을 갱신할 때 updateMatrix()/updateMatrixWorld(true)를 함께 호출한다.
  pondWaterMesh.matrixAutoUpdate = false;
  pondWaterMesh.updateMatrix();
  pondWaterMesh.updateMatrixWorld(true);
  scene.add(root);
}
