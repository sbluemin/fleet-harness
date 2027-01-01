import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Euler,
  Group,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  type MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from "three";

import timber from "./fence-timber.json";
import { createBushGeometry, createPlantGeometry, type PlantLevel } from "./meadow-plants.js";

/**
 * 초원 월드 & 심시티 사령관 마을용 공용 단위 지오메트리 풀 + 재질 버킷 `InstancedMesh` 빌더.
 *
 * - 단위 프리미티브 지오메트리(`box`, `cylinder`, `cone`, `sphere`, `dodecaSmooth`, `dodecaFlat`,
 *   `octahedron`, `planeXZ`, `torusXZ`, `gableWall`)를 모듈 레벨에서 1회만 생성해 재사용한다.
 * - 동일 `(geometry, material, castShadow, receiveShadow, renderOrder)` 조합을 하나의 `InstancedMesh`로
 *   배칭해, 마을·Theater 구역이 50~150개 늘어나도 추가 draw call을 15~20개 이내로 억제한다.
 * - `disposeObjectTree()`는 `userData.shared === true`로 표시된 공용 지오메트리·머티리얼은 보존하면서
 *   `InstancedMesh` 인스턴스 버퍼와 비공유 리소스만 안전하게 해제해 GPU 메모리 누수를 차단한다.
 */

export type UnitGeometryKey =
  | "box"
  | "cylinder"
  | "cylinderTapered"
  | "cone"
  | "sphere"
  | "sphereLow"
  | "treeBough"
  | "leafCrown"
  | "pineSkirt"
  | `bush${PlantLevel}`
  | `florets${PlantLevel}`
  | `mound${PlantLevel}`
  | `spray${PlantLevel}`
  | `plume${PlantLevel}`
  | "dodecaSmooth"
  | "dodecaFlat"
  | "fieldStone"
  | "fenceTimber"
  | "octahedron"
  | "planeXZ"
  | "torusXZ"
  | "torusLow"
  | "gableWall";

export type Vec3Tuple = readonly [number, number, number];

export interface BucketInstanceOptions {
  readonly color?: number | Color | undefined;
  readonly castShadow?: boolean | undefined;
  readonly receiveShadow?: boolean | undefined;
  readonly renderOrder?: number | undefined;
}

export interface PitchedRoofOptions {
  readonly x?: number | undefined;
  readonly y: number;
  readonly z?: number | undefined;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly roofColor?: number | Color | undefined;
  readonly includeGableWall?: boolean | undefined;
  readonly castShadow?: boolean | undefined;
  readonly receiveShadow?: boolean | undefined;
}

/** 카메라 거리로 끊어 그리는 등급. 같은 등급은 `scene-instance-range.ts`가 정한 거리에서 함께 사라진다. */
export type InstanceRange = "tree" | "detail" | "near" | "mid" | "beyond";

/** 자리(구획)별로 묶어 정렬한 인스턴스. 카메라 둘레 구획만 골라 `mesh`에 담는다. */
export interface RangedInstances {
  readonly range: InstanceRange;
  readonly mesh: InstancedMesh;
  readonly matrices: Float32Array;
  readonly colors: Float32Array | null;
  /** 구획마다 [구획 x, 구획 z, 시작, 개수]. */
  readonly tiles: Int32Array;
}

export interface InstancedBucketStats {
  readonly bucketCount: number;
  readonly totalInstances: number;
}

export interface InstancedBucketBuilder {
  /** 로컬 좌표계 프레임을 푸시한다(중첩 가능). 마을 → 구역 → 건물 단위로 로컬 좌표를 그대로 작성할 수 있다. */
  withFrame(x: number, y: number, z: number, rotY: number, scale: number, fn: () => void): void;
  /** `fn`이 추가하는 인스턴스를 거리로 끊어 그릴 수 있게 따로 묶는다. 빌더에 구획 크기를 주지 않았으면 아무 일도 하지 않는다. */
  withRange(range: InstanceRange, fn: () => void): void;
  /** 같은 자리에 가까운 모델(`near`)과 먼 모델(`far`)을 함께 담아 거리로 바꿔 그린다. 구획 크기를 주지 않았으면 가까운 모델만 담는다. */
  withPlantLevels(far: "mid" | "beyond", fn: (level: PlantLevel) => void): void;
  /** 임의의 로컬-투-월드 행렬로 인스턴스를 추가한다. */
  addMatrix(
    geoKey: UnitGeometryKey,
    material: Material,
    localMatrix: Matrix4,
    options?: BucketInstanceOptions,
  ): void;
  /** 일반 단위 프리미티브 추가 (현재 프레임 기준 위치·크기·오일러 회전). */
  add(
    geoKey: UnitGeometryKey,
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions,
  ): void;
  addBox(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions,
  ): void;
  addCylinder(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions & { readonly tapered?: boolean | undefined },
  ): void;
  addCone(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions,
  ): void;
  addSphere(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions & { readonly low?: boolean | undefined },
  ): void;
  addDodeca(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions & { readonly flat?: boolean | undefined },
  ): void;
  addOctahedron(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions,
  ): void;
  addPlane(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions,
  ): void;
  addTorus(
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions & { readonly low?: boolean | undefined },
  ): void;
  /** 박공지붕(좌/우 지붕면 + 용마루 + 선택적 삼각 박공벽/동바리)을 버킷에 일괄 추가한다. */
  addPitchedRoof(
    roofMaterial: Material,
    gableWallMaterial: Material,
    timberMaterial: Material,
    options: PitchedRoofOptions,
  ): void;
  /** 누적된 버킷을 `InstancedMesh`로 컴파일해 단일 `Group`으로 반환한다. */
  build(name?: string): Group;
  /** `build()`가 만든 묶음 중 거리로 끊어 그릴 것들. */
  getRanged(): readonly RangedInstances[];
  /** 현재까지 누적된 버킷/인스턴스 통계를 조회한다. */
  getStats(): InstancedBucketStats;
}

const SHARED_FLAG = "__fleetSharedResource";

export function markSharedGeometry<T extends BufferGeometry>(geo: T): T {
  geo.userData[SHARED_FLAG] = true;
  return geo;
}

export function markSharedMaterial<T extends Material>(mat: T): T {
  mat.userData[SHARED_FLAG] = true;
  return mat;
}

export function isSharedResource(obj: { readonly userData: Record<string, unknown> } | null | undefined): boolean {
  return Boolean(obj?.userData?.[SHARED_FLAG]);
}

function createUnitGableWallGeometry(): BufferGeometry {
  const positions = new Float32Array([
    // 전면 삼각형 (+Z)
    -0.5, 0, 0.5,
    0.5, 0, 0.5,
    0, 1, 0.5,
    // 후면 삼각형 (-Z)
    0.5, 0, -0.5,
    -0.5, 0, -0.5,
    0, 1, -0.5,
  ]);
  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 0.5, 1,
    0, 0, 1, 0, 0.5, 1,
  ]);
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(positions, 3));
  geo.setAttribute("normal", new BufferAttribute(normals, 3));
  geo.setAttribute("uv", new BufferAttribute(uvs, 2));
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

// 수관 전용 60면. 잎 다발의 골과 끝을 엇갈리게 쌓고, 그늘과 햇빛을 정점에 구워 둔다.
function createLeafCrown(pine: boolean): BufferGeometry {
  const geo = new SphereGeometry(0.5, 10, 4);
  const pos = geo.getAttribute("position");
  const uv = geo.getAttribute("uv");
  const colors = new Float32Array(pos.count * 3);
  const profile = pine ? [0, 0.21, 0.37, 0.51, 0] : [0, 0.39, 0.50, 0.35, 0];
  for (let i = 0; i < pos.count; i++) {
    const row = Math.floor(i / 11);
    const angle = (i % 11) * Math.PI / 5;
    const edge = row === 0 || row === 4 ? 0 : 1;
    const lobe = edge * (0.62 * Math.cos(angle * 5) + 0.38 * Math.sin(angle * 3 + row));
    const r = profile[row]! * (1 + 0.16 * lobe);
    const y = pos.getY(i) - (pine ? 0.09 : 0.062) * lobe;
    const a = angle + row * 0.16;
    pos.setXYZ(i, -r * Math.cos(a) + y * 0.09, y, r * Math.sin(a));
    // UV 경계에서 양쪽 법선이 같도록 같은 방사 방향으로 둥글린다.
    const slope = row === 0 ? 1 : row === 4 ? -1 : (2 - row) * 0.59 + (pine ? 0.32 : 0);
    const radial = Math.sqrt(1 - slope * slope);
    geo.getAttribute("normal").setXYZ(i, -Math.cos(a) * radial, slope, Math.sin(a) * radial);
    uv.setX(i, uv.getX(i) * 2);
    const light = 1 + y * 0.44 + lobe * 0.19;
    colors.set([light + y * 0.18, light, light - y * 0.18], i * 3);
  }
  geo.setAttribute("color", new BufferAttribute(colors, 3));
  return markSharedGeometry(geo);
}

// 뿌리에서 가지 끝까지 완만한 굽이와 수피 세로 골을 공유한다.
function createTreeBough(): BufferGeometry {
  const geo = new CylinderGeometry(0.31, 0.5, 1, 6, 2);
  const pos = geo.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ridge = Math.cos(3 * Math.atan2(x, z));
    const width = 1 + ridge * (0.07 - y * 0.1);
    pos.setXYZ(i, x * width + 0.09 * (1 - 4 * y * y), y, z * width);
    const light = 1.06 + ridge * 0.21 + y * 0.24;
    colors.set([light, light, light * 0.96], i * 3);
  }
  geo.setAttribute("color", new BufferAttribute(colors, 3));
  return markSharedGeometry(geo);
}

// Blender에서 다듬은 들판의 돌. 아래에서 위로 일곱 점씩 네 고리와 둥근 윗면의 중심이다.
const FIELD_STONE_RINGS: readonly Vec3Tuple[] = [
  [0.14, -0.42, -0.217], [-0.057, -0.42, -0.408], [-0.319, -0.42, -0.399], [-0.409, -0.42, -0.1], [-0.359, -0.42, 0.215], [-0.1, -0.42, 0.3], [0.121, -0.42, 0.155],
  [0.286, -0.049, -0.157], [0.05, -0.183, -0.435], [-0.275, -0.172, -0.455], [-0.42, -0.155, -0.124], [-0.386, -0.078, 0.299], [-0.075, 0.006, 0.434], [0.208, -0.038, 0.301],
  [0.33, 0.274, -0.032], [0.134, 0.192, -0.313], [-0.148, 0.14, -0.357], [-0.309, 0.207, -0.105], [-0.3, 0.221, 0.292], [-0.041, 0.336, 0.44], [0.216, 0.294, 0.36],
  [0.202, 0.423, 0.017], [0.086, 0.425, -0.189], [-0.091, 0.337, -0.234], [-0.217, 0.408, -0.098], [-0.222, 0.407, 0.169], [-0.07, 0.469, 0.285], [0.102, 0.484, 0.256],
  [-0.058, 0.531, 0.047],
];

/** 고리마다 정점을 공유해 닳은 모서리의 법선을 잇는다. 밑면은 땅에 묻힌다. */
function createFieldStone(): BufferGeometry {
  const sides = 7;
  const top = FIELD_STONE_RINGS.length - 1;
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const [x, y, z] of FIELD_STONE_RINGS) uvs.push(x + 0.5 + 0.28 * y, z + 0.5 - 0.64 * y);
  for (let i = 0; i < top; i += 1) {
    const next = (i + 1) % sides === 0 ? i + 1 - sides : i + 1;
    if (i + sides >= top) indices.push(i, next, top);
    else indices.push(i, next, next + sides, i, next + sides, i + sides);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(FIELD_STONE_RINGS.flat()), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

// Blender에서 길이 방향(+Z)으로 모서리를 깎은 각재. 무늬는 공용 그림의 목재 칸을 따른다.
function createFenceTimber(): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(Float32Array.from(timber.position, (v) => v / 100), 3));
  geo.setAttribute("normal", new BufferAttribute(Float32Array.from(timber.normal, (v) => v / 100), 3));
  geo.setAttribute("color", new BufferAttribute(Float32Array.from(timber.color, (v) => v / 100), 3));
  geo.setAttribute("uv", new BufferAttribute(Float32Array.from(timber.uv, (v) => v / 1024), 2));
  geo.setIndex(timber.index);
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

let unitGeometries: Readonly<Record<UnitGeometryKey, BufferGeometry>> | null = null;
let unitGeoRefCount = 0;

/** 단위 프리미티브 지오메트리 풀을 지연 1회 생성해 반환한다. */
export function getUnitGeometries(): Readonly<Record<UnitGeometryKey, BufferGeometry>> {
  if (unitGeometries) return unitGeometries;

  const planeXZ = new PlaneGeometry(1, 1);
  planeXZ.rotateX(-Math.PI * 0.5);
  planeXZ.computeBoundingSphere();

  const torusXZ = new TorusGeometry(0.5, 0.085, 8, 16);
  torusXZ.rotateX(Math.PI * 0.5);
  torusXZ.computeBoundingSphere();

  const torusLow = new TorusGeometry(0.5, 0.085, 6, 12);
  torusLow.rotateX(Math.PI * 0.5);
  torusLow.computeBoundingSphere();

  const box = new BoxGeometry(1, 1, 1);
  const cylinder = new CylinderGeometry(0.5, 0.5, 1, 10);
  const cylinderTapered = new CylinderGeometry(0.36, 0.5, 1, 10);
  const cone = new ConeGeometry(0.5, 1, 8);
  const sphere = new SphereGeometry(0.5, 10, 8);
  const sphereLow = new SphereGeometry(0.5, 6, 4);
  // 유기적 부드러운 수관·덤불용 경량 스무스 지오메트리(64삼각형, 기존 Dodecahedron detail=1 144삼각형 대비 -55.6%)
  const dodecaSmooth = new SphereGeometry(0.5, 8, 5);
  const dsPos = dodecaSmooth.attributes["position"];
  if (dsPos) {
    for (let i = 0; i < dsPos.count; i += 1) {
      const vx = dsPos.getX(i);
      const vy = dsPos.getY(i);
      const vz = dsPos.getZ(i);
      const wobble = 1.0 + 0.065 * Math.sin(vx * 7.4 + vz * 5.2) * Math.cos(vy * 6.6 - vx * 3.8);
      dsPos.setXYZ(i, vx * wobble, vy * wobble, vz * wobble);
    }
    dsPos.needsUpdate = true;
    dodecaSmooth.computeVertexNormals();
  }
  const dodecaFlat = new DodecahedronGeometry(0.5, 0);
  const octahedron = new OctahedronGeometry(0.5, 0);

  for (const geo of [box, cylinder, cylinderTapered, cone, sphere, sphereLow, dodecaSmooth, dodecaFlat, octahedron]) {
    geo.computeBoundingSphere();
    markSharedGeometry(geo);
  }
  markSharedGeometry(planeXZ);
  markSharedGeometry(torusXZ);
  markSharedGeometry(torusLow);

  unitGeometries = {
    box,
    cylinder,
    cylinderTapered,
    treeBough: createTreeBough(),
    leafCrown: createLeafCrown(false),
    pineSkirt: createLeafCrown(true),
    bushNear: markSharedGeometry(createBushGeometry("bushNear")),
    bushFar: markSharedGeometry(createBushGeometry("bushFar")),
    floretsNear: markSharedGeometry(createPlantGeometry("floretsNear")),
    floretsFar: markSharedGeometry(createPlantGeometry("floretsFar")),
    moundNear: markSharedGeometry(createBushGeometry("moundNear")),
    moundFar: markSharedGeometry(createBushGeometry("moundFar")),
    sprayNear: markSharedGeometry(createPlantGeometry("sprayNear")),
    sprayFar: markSharedGeometry(createPlantGeometry("sprayFar")),
    plumeNear: markSharedGeometry(createBushGeometry("plumeNear")),
    plumeFar: markSharedGeometry(createBushGeometry("plumeFar")),
    cone,
    sphere,
    sphereLow,
    dodecaSmooth,
    dodecaFlat,
    fieldStone: createFieldStone(),
    fenceTimber: createFenceTimber(),
    octahedron,
    planeXZ,
    torusXZ,
    torusLow,
    gableWall: createUnitGableWallGeometry(),
  };
  return unitGeometries;
}

/** 월드 런타임이 공유 단위 지오메트리 풀의 참조를 잡는다(중첩 마운트 보호). */
export function acquireUnitGeometries(): Readonly<Record<UnitGeometryKey, BufferGeometry>> {
  unitGeoRefCount += 1;
  return getUnitGeometries();
}

/** 월드 런타임 종료 시 참조를 놓고, 마지막 참조(0)일 때만 dispose해 이전 WebGLRenderer 리스너 누적을 끊는다. */
export function releaseUnitGeometries(): void {
  if (unitGeoRefCount > 0) unitGeoRefCount -= 1;
  if (unitGeoRefCount > 0) return;
  disposeUnitGeometries();
}

/** 활성 참조가 없을 때 공유 단위 지오메트리를 dispose한다. */
export function disposeUnitGeometries(): void {
  if (unitGeoRefCount > 0 || !unitGeometries) return;
  const geometries = Object.values(unitGeometries);
  unitGeometries = null;
  for (const geo of geometries) geo.dispose();
}

const GEOMETRY_INDEX: Readonly<Record<UnitGeometryKey, number>> = {
  box: 0, cylinder: 1, cylinderTapered: 2, cone: 3, sphere: 4, sphereLow: 5, treeBough: 6, leafCrown: 7, pineSkirt: 8,
  bushNear: 9, dodecaSmooth: 10, dodecaFlat: 11, octahedron: 12, planeXZ: 13, torusXZ: 14, torusLow: 15, gableWall: 16, fieldStone: 17,
  bushFar: 18, floretsNear: 19, floretsFar: 20, moundNear: 21, moundFar: 22, sprayNear: 23, sprayFar: 24, plumeNear: 25, plumeFar: 26, fenceTimber: 27,
};

interface BucketEntry {
  readonly geoKey: UnitGeometryKey;
  readonly material: Material;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  readonly renderOrder: number;
  /** 앞에서부터 `colors.length`개만 쓴다. 모자라면 두 배로 늘린다. */
  matrices: Float32Array;
  readonly colors: (number | Color | null)[];
  readonly range: InstanceRange | null;
  /** 물체 하나가 구획 경계에서 갈라지지 않도록, 조각이 아니라 물체 원점의 x·z를 기억한다. */
  readonly anchors: number[];
  hasColor: boolean;
}

const RANGE_INDEX: Readonly<Record<InstanceRange, number>> = { tree: 1, detail: 2, near: 3, mid: 4, beyond: 5 };

const WHITE_COLOR = new Color(0xffffff);
const TMP_POS = new Vector3();
const TMP_SCALE = new Vector3();
const TMP_EULER = new Euler();
const TMP_QUAT = new Quaternion();
const TMP_LOCAL_MAT = new Matrix4();
const TMP_WORLD_MAT = new Matrix4();
const TMP_FRAME_MAT = new Matrix4();
const TMP_COLOR = new Color();

export function createInstancedBucketBuilder(options?: {
  readonly rangeSpan?: number | undefined;
  readonly wood?: { readonly matWood: MeshStandardMaterial; readonly matWoodLight: MeshStandardMaterial };
}): InstancedBucketBuilder {
  const wood = options?.wood;
  const dark = wood?.matWood.color;
  const light = wood?.matWoodLight.color;
  const woodTint = dark && light ? new Color(dark.r / light.r, dark.g / light.g, dark.b / light.b) : undefined;
  const rangeSpan = options?.rangeSpan;
  const ranged: RangedInstances[] = [];
  let activeRange: InstanceRange | null = null;
  const buckets: BucketEntry[] = [];
  const bucketsByMaterial = new Map<Material, Map<number, BucketEntry>>();
  const frameStack: Matrix4[] = [];
  let totalInstances = 0;

  function getOrCreateBucket(
    geoKey: UnitGeometryKey,
    material: Material,
    options?: BucketInstanceOptions,
  ): BucketEntry {
    const castShadow = options?.castShadow === true;
    const receiveShadow = options?.receiveShadow === true;
    const renderOrder = options?.renderOrder ?? 0;
    // 조각마다 부르므로 문자열을 만들지 않는다. `renderOrder`는 소수일 수 있어 가장 큰 자리에 둔다.
    const range = activeRange === null ? 0 : RANGE_INDEX[activeRange];
    const key = renderOrder * 4096 + GEOMETRY_INDEX[geoKey] * 24 + range * 4 + (castShadow ? 2 : 0) + (receiveShadow ? 1 : 0);
    let ofMaterial = bucketsByMaterial.get(material);
    if (!ofMaterial) bucketsByMaterial.set(material, (ofMaterial = new Map()));
    let entry = ofMaterial.get(key);
    if (!entry) {
      entry = {
        geoKey,
        material,
        castShadow,
        receiveShadow,
        renderOrder,
        matrices: new Float32Array(16 * 16),
        colors: [],
        range: activeRange,
        anchors: [],
        hasColor: false,
      };
      ofMaterial.set(key, entry);
      buckets.push(entry);
    }
    return entry;
  }

  function pushMatrixInternal(
    geoKey: UnitGeometryKey,
    material: Material,
    localMatrix: Matrix4,
    options?: BucketInstanceOptions,
  ): void {
    // 울타리가 쓰던 두 묶음 중 하나는 새 각재에 내준다. 같은 그림을 쓰는 두 목재 상자는
    // 그림자와 거리 제한이 없는 경우에만 밝은 쪽에 모으고, 색 차이를 인스턴스에 보존한다.
    const tint = wood && geoKey === "box" && material === wood.matWood && !activeRange &&
      !options?.castShadow && !options?.receiveShadow && !options?.renderOrder ? woodTint : undefined;
    const bucket = getOrCreateBucket(geoKey, tint && wood ? wood.matWoodLight : material, options);
    const parentFrame = frameStack.length > 0 ? frameStack[frameStack.length - 1] : undefined;
    const finalMat = parentFrame
      ? TMP_WORLD_MAT.multiplyMatrices(parentFrame, localMatrix)
      : localMatrix;

    const e = finalMat.elements;
    const offset = bucket.colors.length * 16;
    if (offset === bucket.matrices.length) {
      const grown = new Float32Array(offset * 2);
      grown.set(bucket.matrices);
      bucket.matrices = grown;
    }
    for (let i = 0; i < 16; i += 1) bucket.matrices[offset + i] = e[i]!;

    if (tint) {
      bucket.hasColor = true;
      bucket.colors.push(new Color(options?.color ?? 0xffffff).multiply(tint));
    } else if (options?.color !== undefined) {
      bucket.hasColor = true;
      const hex = typeof options.color === "number" ? options.color : options.color.getHex();
      bucket.colors.push(hex);
    } else {
      bucket.colors.push(null);
    }
    if (bucket.range) {
      const origin = frameStack.length > 0 ? frameStack[0]!.elements : e;
      bucket.anchors.push(origin[12]!, origin[14]!);
    }
    totalInstances += 1;
  }

  function addPrimitive(
    geoKey: UnitGeometryKey,
    material: Material,
    position: Vec3Tuple,
    scale: Vec3Tuple,
    rotation?: Vec3Tuple,
    options?: BucketInstanceOptions,
  ): void {
    TMP_POS.set(position[0], position[1], position[2]);
    if (rotation) {
      TMP_EULER.set(rotation[0], rotation[1], rotation[2]);
      TMP_QUAT.setFromEuler(TMP_EULER);
    } else {
      TMP_QUAT.identity();
    }
    TMP_SCALE.set(scale[0], scale[1], scale[2]);
    TMP_LOCAL_MAT.compose(TMP_POS, TMP_QUAT, TMP_SCALE);
    pushMatrixInternal(geoKey, material, TMP_LOCAL_MAT, options);
  }

  const builder: InstancedBucketBuilder = {
    withRange(range, fn) {
      if (rangeSpan === undefined || activeRange) {
        fn();
        return;
      }
      activeRange = range;
      fn();
      activeRange = null;
    },
    withPlantLevels(far, fn) {
      builder.withRange("near", () => fn("Near"));
      if (rangeSpan !== undefined && !activeRange) builder.withRange(far, () => fn("Far"));
    },
    withFrame(x, y, z, rotY, scale, fn) {
      TMP_POS.set(x, y, z);
      TMP_EULER.set(0, rotY, 0);
      TMP_QUAT.setFromEuler(TMP_EULER);
      TMP_SCALE.set(scale, scale, scale);
      TMP_FRAME_MAT.compose(TMP_POS, TMP_QUAT, TMP_SCALE);

      const nextFrame = new Matrix4();
      const parentFrame = frameStack.length > 0 ? frameStack[frameStack.length - 1] : undefined;
      if (parentFrame) {
        nextFrame.multiplyMatrices(parentFrame, TMP_FRAME_MAT);
      } else {
        nextFrame.copy(TMP_FRAME_MAT);
      }
      frameStack.push(nextFrame);
      try {
        fn();
      } finally {
        frameStack.pop();
      }
    },
    addMatrix(geoKey, material, localMatrix, options) {
      pushMatrixInternal(geoKey, material, localMatrix, options);
    },
    add: addPrimitive,
    addBox(material, position, scale, rotation, options) {
      addPrimitive("box", material, position, scale, rotation, options);
    },
    addCylinder(material, position, scale, rotation, options) {
      const geoKey: UnitGeometryKey = options?.tapered ? "cylinderTapered" : "cylinder";
      addPrimitive(geoKey, material, position, scale, rotation, options);
    },
    addCone(material, position, scale, rotation, options) {
      addPrimitive("cone", material, position, scale, rotation, options);
    },
    addSphere(material, position, scale, rotation, options) {
      const geoKey: UnitGeometryKey = options?.low ? "sphereLow" : "sphere";
      addPrimitive(geoKey, material, position, scale, rotation, options);
    },
    addDodeca(material, position, scale, rotation, options) {
      const geoKey: UnitGeometryKey = options?.flat ? "dodecaFlat" : "dodecaSmooth";
      addPrimitive(geoKey, material, position, scale, rotation, options);
    },
    addOctahedron(material, position, scale, rotation, options) {
      addPrimitive("octahedron", material, position, scale, rotation, options);
    },
    addPlane(material, position, scale, rotation, options) {
      addPrimitive("planeXZ", material, position, scale, rotation, options);
    },
    addTorus(material, position, scale, rotation, options) {
      const geoKey: UnitGeometryKey = options?.low ? "torusLow" : "torusXZ";
      addPrimitive(geoKey, material, position, scale, rotation, options);
    },
    addPitchedRoof(roofMaterial, gableWallMaterial, timberMaterial, opts) {
      const ox = opts.x ?? 0;
      const oy = opts.y;
      const oz = opts.z ?? 0;
      const { width, height, depth } = opts;
      const castShadow = opts.castShadow ?? true;
      const receiveShadow = opts.receiveShadow ?? true;
      const includeGableWall = opts.includeGableWall ?? true;
      const slopeLen = Math.hypot(width * 0.5 + 0.28, height);
      const slopeAngle = Math.atan2(height, width * 0.5 + 0.28);

      addPrimitive(
        "box",
        roofMaterial,
        [ox - (width * 0.25 + 0.10), oy + height * 0.48, oz],
        [slopeLen, 0.11, depth + 0.44],
        [0, 0, slopeAngle],
        { color: opts.roofColor, castShadow, receiveShadow },
      );
      addPrimitive(
        "box",
        roofMaterial,
        [ox + (width * 0.25 + 0.10), oy + height * 0.48, oz],
        [slopeLen, 0.11, depth + 0.44],
        [0, 0, -slopeAngle],
        { color: opts.roofColor, castShadow, receiveShadow },
      );
      addPrimitive(
        "box",
        timberMaterial,
        [ox, oy + height - 0.02, oz],
        [0.16, 0.14, depth + 0.50],
        undefined,
        { castShadow },
      );

      if (includeGableWall) {
        const gw = width * 0.99;
        const gh = height * 0.94;
        const gd = depth * 0.99;
        addPrimitive(
          "gableWall",
          gableWallMaterial,
          [ox, oy, oz],
          [gw, gh, gd],
          undefined,
          { castShadow, receiveShadow },
        );
        const hd = depth * 0.495;
        addPrimitive("box", timberMaterial, [ox, oy + gh * 0.48, oz + hd + 0.02], [0.11, gh * 0.96, 0.08]);
        addPrimitive("box", timberMaterial, [ox, oy + gh * 0.48, oz - hd - 0.02], [0.11, gh * 0.96, 0.08]);
      }
    },
    build(name = "instanced-world-buckets") {
      const geos = getUnitGeometries();
      const group = new Group();
      group.name = name;

      for (const bucket of buckets) {
        const count = bucket.colors.length;
        if (count === 0) continue;
        const mesh = new InstancedMesh(geos[bucket.geoKey], bucket.material, count);
        mesh.castShadow = bucket.castShadow;
        mesh.receiveShadow = bucket.receiveShadow;
        mesh.renderOrder = bucket.renderOrder;

        mesh.instanceMatrix.array.set(bucket.matrices.subarray(0, count * 16));
        if (bucket.hasColor) {
          for (let i = 0; i < count; i += 1) {
            const hex = bucket.colors[i];
            if (hex !== null && hex !== undefined) {
              mesh.setColorAt(i, typeof hex === "number" ? TMP_COLOR.setHex(hex) : hex);
            } else {
              mesh.setColorAt(i, WHITE_COLOR);
            }
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        if (bucket.range && rangeSpan !== undefined) ranged.push(sortIntoTiles(mesh, bucket.range, bucket.anchors, rangeSpan));
        group.add(mesh);
      }

      return group;
    },
    getRanged() {
      return ranged;
    },
    getStats() {
      return { bucketCount: buckets.length, totalInstances };
    },
  };

  return builder;
}

/** 구획 번호 한 쌍을 숫자 하나로 묶는다. 구획 번호의 절댓값은 이 절반보다 훨씬 작다. */
const TILE_KEY_ROW = 65536;

export function sortIntoTiles(mesh: InstancedMesh, range: InstanceRange, anchors: readonly number[], span: number): RangedInstances {
  const count = mesh.count;
  const byTile = new Map<number, number[]>();
  for (let i = 0; i < count; i += 1) {
    const key = Math.floor(anchors[i * 2]! / span) * TILE_KEY_ROW + Math.floor(anchors[i * 2 + 1]! / span);
    const list = byTile.get(key);
    if (list) list.push(i);
    else byTile.set(key, [i]);
  }
  const sourceMatrices = mesh.instanceMatrix.array;
  const sourceColors = mesh.instanceColor?.array;
  const matrices = new Float32Array(count * 16);
  const colors = sourceColors ? new Float32Array(count * 3) : null;
  const tiles = new Int32Array(byTile.size * 4);
  let cursor = 0;
  let tile = 0;
  for (const [key, list] of byTile) {
    const tx = Math.round(key / TILE_KEY_ROW);
    tiles.set([tx, key - tx * TILE_KEY_ROW, cursor, list.length], tile * 4);
    tile += 1;
    for (const i of list) {
      for (let k = 0; k < 16; k += 1) matrices[cursor * 16 + k] = sourceMatrices[i * 16 + k]!;
      if (colors && sourceColors) for (let k = 0; k < 3; k += 1) colors[cursor * 3 + k] = sourceColors[i * 3 + k]!;
      cursor += 1;
    }
  }
  return { range, mesh, matrices, colors, tiles };
}

/**
 * 서브트리 내 모든 비공유 지오메트리·머티리얼과 `InstancedMesh` GPU 버퍼를 안전하게 해제한다.
 * `markSharedGeometry` / `markSharedMaterial`로 표시된 공용 리소스는 건드리지 않는다.
 */
export function disposeObjectTree(
  root: Object3D,
  options?: {
    readonly skipGeometries?: ReadonlySet<BufferGeometry> | undefined;
    readonly skipMaterials?: ReadonlySet<Material> | undefined;
  },
): void {
  const disposedGeos = new Set<BufferGeometry>();
  const disposedMats = new Set<Material>();

  root.traverse((child) => {
    if (child instanceof InstancedMesh) {
      // InstancedMesh.dispose()는 instanceMatrix / instanceColor 버퍼만 해제한다.
      child.dispose();
    }
    if (child instanceof Mesh) {
      const geo = child.geometry;
      if (
        geo
        && !disposedGeos.has(geo)
        && !isSharedResource(geo)
        && !options?.skipGeometries?.has(geo)
      ) {
        geo.dispose();
        disposedGeos.add(geo);
      }
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const mat of mats) {
        if (
          mat
          && !disposedMats.has(mat)
          && !isSharedResource(mat)
          && !options?.skipMaterials?.has(mat)
        ) {
          mat.dispose();
          disposedMats.add(mat);
        }
      }
    }
  });
}
