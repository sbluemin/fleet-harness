import type { Color, Group, Intersection, Material, MeshStandardMaterial, Object3D, Raycaster, Texture, Vector3 } from "three";
import type { WorldGraphicsQuality } from "../../../shared/world-types.js";
import type { WorldAssetRegistry } from "../world-asset-registry.js";

/**
 * 더 월드 지역(Region) 등록 계약.
 *
 * - 지역은 `regions/<id>/index.ts`에서 `WorldRegionDefinition` 하나를 내보낸다. 자리와 길 입구는 `region-layout.ts`가 정한다.
 * - 가로 좌표는 모두 지역 중심 기준(lx, lz)이고 회전은 없다. 높이 y만 월드 절대값이다.
 * - `ground`와 정적 배열은 화면 없이도 읽힌다(길찾기·착지·미니맵). 난수는 좌표나 고정 시드로만 만든다.
 */

export type WorldRegionId = "forest" | "harbor" | "alpine" | "canyon" | "maple" | "sunflower" | "wetland" | "springs";

export interface RegionPlacement {
  readonly id: WorldRegionId;
  /** 지역 중심의 월드 좌표. */
  readonly x: number;
  readonly z: number;
  /** 이 반경 안의 땅 높이·막힘·색을 지역이 정한다. */
  readonly radius: number;
  /** 월드 길이 지역에 닿는 입구(지역 기준). 안쪽 길은 여기서 시작한다. */
  readonly gate: RegionPoint;
  /** 설정하면 지역 가장자리에서 이 거리(m) 밖에서는 원경도 숨겨 중앙 광장 드로우 증가를 막는다. */
  readonly farHideDistance?: number | undefined;
}

export interface RegionPoint {
  readonly x: number;
  readonly z: number;
}

/**
 * 지역 원 밖까지 이어지는 땅(예: 수평선으로 열린 바다).
 * 산줄기까지 더한 초원 높이를 받아 고치므로, 지역과 상관없는 자리에서는 받은 값을 그대로 돌려준다.
 */
export interface RegionOuterGround {
  height(lx: number, lz: number, baseY: number): number;
  /** 땅이 이보다 낮으면 걸을 수 없다. 물이 없으면 `null`. */
  waterLevel(lx: number, lz: number): number | null;
}

export type RegionSurface = "grass" | "stone" | "wood";

export interface RegionGround {
  /** 원형 기본 경계와 혼합 띠 대신 쓰는 지역 점유율(0~1). 길게 뻗은 부두·진입로도 포함한다. */
  coverage?(lx: number, lz: number): number;
  /** 땅 메쉬의 최대 격자 간격(m). 좁은 선반이나 골짜기가 있으면 줄인다. 기본값 2. */
  readonly meshStep?: number | undefined;
  /** 땅 높이. `baseY`는 지역이 없을 때의 초원 높이이며, 가장자리에서는 틀이 둘을 섞는다. */
  height(lx: number, lz: number, baseY: number): number;
  /**
   * 다리·부두·전망대처럼 땅 위에 뜬 걷는 면의 높이. 없으면 `null`.
   * 한 좌표에 걷는 면은 하나뿐이므로 상판 아래 땅은 물이거나 막힌 곳이어야 한다.
   */
  deckHeight?(lx: number, lz: number): number | null;
  /** 수면 높이. 땅이 이보다 낮고 상판이 없으면 걸을 수 없다. */
  waterLevel?(lx: number, lz: number): number | null;
  readonly outer?: RegionOuterGround | undefined;
  /** 물과 급경사(`REGION_MAX_SLOPE`) 말고도 막을 곳. */
  blocked?(lx: number, lz: number): boolean;
  /** 발소리 재질. 상판은 따로 정하지 않으면 `wood`, 땅은 `grass`. */
  surface?(lx: number, lz: number): RegionSurface;
  /** 초원의 풀·들꽃을 남길 비율(0..1). 없으면 지역 안에는 나지 않는다. 초원 나무와 울타리는 지역에 들어오지 않는다. */
  meadow?(lx: number, lz: number): number;
  /** 땅 색을 `out`에 쓰고 초원 색과 섞을 비율(0..1)을 돌려준다. */
  tint?(lx: number, lz: number, y: number, out: Color): number;
}

export interface RegionCollider extends RegionPoint {
  readonly r: number;
}

/** 3인칭 카메라가 피해 갈 수직 원기둥. */
export interface RegionOccluder extends RegionPoint {
  readonly radius: number;
  readonly height: number;
  readonly minY?: number | undefined;
  readonly kind?: "wall" | "tree" | "building" | "prop" | undefined;
}

export interface RegionPath {
  readonly points: readonly RegionPoint[];
  readonly width: number;
  /** 흙과 자갈이 함께 물드는 색(sRGB). 없으면 초원 길 색이다. 입구에서는 초원 길과 섞인다. */
  readonly color?: number | undefined;
}

/** 지도와 순간이동이 가리키는 볼거리. `x, z`는 걸어서 설 수 있는 자리다. */
export interface RegionLandmark extends RegionPoint {
  readonly id: string;
}

/** 지역이 먼저 써야 하는 공유 재질. 새 재질은 셰이더 프로그램 수를 늘린다. */
export interface RegionMaterialPalette {
  readonly stone: MeshStandardMaterial;
  readonly stoneDark: MeshStandardMaterial;
  readonly marble: MeshStandardMaterial;
  readonly plaster: MeshStandardMaterial;
  readonly timber: MeshStandardMaterial;
  readonly wood: MeshStandardMaterial;
  readonly woodLight: MeshStandardMaterial;
  readonly bark: MeshStandardMaterial;
  /** 정점 색에 담긴 수피 골과 잎 음영을 쓰는 나무 재질들. */
  readonly treeBark: MeshStandardMaterial;
  readonly crown: MeshStandardMaterial;
  readonly iron: MeshStandardMaterial;
  readonly brass: MeshStandardMaterial;
  readonly canvas: MeshStandardMaterial;
  /** 인스턴스 색으로 물들이는 흰 바탕 재질들. */
  readonly roof: MeshStandardMaterial;
  readonly foliage: MeshStandardMaterial;
  readonly accent: MeshStandardMaterial;
  readonly window: MeshStandardMaterial;
  readonly lanternGlass: MeshStandardMaterial;
  readonly snowCap: MeshStandardMaterial;
  readonly water: Material;
}

/** 값이 매 프레임 갱신되는 유니폼. 지역 셰이더는 복사하지 않고 그대로 연결한다. */
export interface RegionSharedUniforms {
  readonly uTime: { value: number };
  readonly uNight: { value: number };
  readonly uSnow: { value: number };
  readonly uSunset: { value: number };
  readonly uAtmoColor: { value: Color };
}

export interface RegionStageContext {
  readonly placement: RegionPlacement;
  readonly materials: RegionMaterialPalette;
  readonly uniforms: RegionSharedUniforms;
  /** 초원과 같은 자갈 타일. 장면이 소유한다. */
  readonly gravelTile: Texture;
  readonly assets: WorldAssetRegistry;
  /** 섞기까지 끝난 실제 땅 높이(상판 제외). 물체를 놓을 때는 `ground.height` 대신 이것을 쓴다. */
  groundHeight(lx: number, lz: number): number;
  isReducedMotion(): boolean;
}

export interface RegionViewer extends RegionPoint {
  readonly y: number;
}

export interface RegionFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly snow: number;
  readonly rain: number;
  readonly sunDir: Vector3;
  readonly quality: WorldGraphicsQuality;
  /** 지역 기준 카메라 위치. */
  readonly cameraX: number;
  readonly cameraY?: number;
  readonly cameraZ: number;
  /** 제독의 월드 좌표. 카메라와 제독 사이를 비울 때 쓴다. */
  readonly player?: RegionViewer | undefined;
  /** 카메라에서 지역 가장자리까지의 거리. 안에 있으면 0. */
  readonly edgeDistance: number;
}

export interface RegionStage {
  /** 땅 메쉬를 덮는 실제 착지 표면. 건물·나무 같은 소품은 제외한다. */
  raycastGround?(raycaster: Raycaster, hits: Intersection[]): void;
  /** 원점이 지역 중심(y = 0)인 그룹. 배치는 틀이 한다. */
  readonly root: Group;
  update?(frame: RegionFrame): void;
  /** `root` 아래 공유 표시가 없는 자원은 틀이 해제한다. 그 밖의 자원만 여기서 해제한다. */
  dispose?(): void;
}

export interface WorldRegionDefinition {
  readonly id: WorldRegionId;
  readonly ground: RegionGround;
  readonly colliders?: readonly RegionCollider[] | undefined;
  readonly occluders?: readonly RegionOccluder[] | undefined;
  /** 밤에 바닥을 비추는 등불 자리. */
  readonly lamps?: readonly RegionPoint[] | undefined;
  readonly paths?: readonly RegionPath[] | undefined;
  readonly landmarks?: readonly RegionLandmark[] | undefined;
  /** 멀리서도 늘 보이는 실루엣. 근경이 켜져도 남으므로 겹치는 부분은 `update`의 거리로 숨긴다. */
  createFar?(ctx: RegionStageContext): RegionStage;
  /** 가까이 갔을 때 한 번 만들고, 멀어지면 숨긴다. */
  createNear?(ctx: RegionStageContext): RegionStage;
}

export type RegionCompile = (object: Object3D) => Promise<void>;
