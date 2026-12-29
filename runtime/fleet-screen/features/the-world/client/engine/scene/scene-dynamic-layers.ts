/** 전체 리빌드 없이 더하고 빼는 캠프·전과 기념비 증분 레이어. */

import {
  type BufferGeometry,
  Color,
  Group,
  InstancedMesh,
  type Material,
  type MaterialEventMap,
  Matrix4,
  type MeshStandardMaterial,
  Object3D,
  Vector3,
} from "three";

import {
  computeVillageTrophyStatueCandidates,
  isVillageTrophyStatueSpotClear,
  type WorldVillageSpec,
  type WorldZoneSpec,
} from "../../../shared/world-types.js";
import { createInstancedBucketBuilder, disposeObjectTree } from "../instanced-buckets.js";
import { createProceduralLanternArch, LANTERN_ARCH_FOOT_X, type ProceduralLanternArchHandle } from "../lantern-arch-prop.js";
import { createTrophyMonumentOrnament, type TrophyMonumentOrnamentHandle } from "../trophy-monument-ornament.js";
import type { SceneContext } from "./scene-context.js";
import {
  applyCustomizerClearanceForObject,
  type CustomizerClearableObject,
  isPointInCustomizerClearance,
} from "./scene-customizer-clearance.js";
import { setFoliageClearZones } from "./scene-foliage-tiles.js";
import { type AnimatedBanner, MAX_ANIM_BANNERS } from "./scene-live-status.js";
import { isInBrookChannel } from "./scene-math.js";
import { markPropBatchesDirty } from "./scene-prop-batches.js";
import { addContactShadow, addFenceRun, addFramedWindow, addHouseRoof, houseTint } from "./scene-props.js";
import type { RoadSegment } from "./scene-road-query.js";
import { buildRoadRibbonMesh } from "./scene-roads.js";
import { INSTANCED_SLOT_TARGET_HEIGHTS } from "./scene-slot-queue.js";
import { rebuildColliderSpatialIndex, rebuildOccluderSpatialIndex } from "./scene-spatial.js";
import { getGroundHeight, getTerrainBaseHeight, isOnDeck } from "./scene-terrain.js";
import type { CameraOccluder, CircleCollider } from "./scene-types.js";
import { addBushFrame } from "./scene-vegetation.js";
import { resolveEffectiveVillageTheme, TONE_ROOF_HEX, villageGateRadius } from "./scene-village-theme.js";

interface OutpostEntry {
  readonly id: string;
  readonly sig: string;
  readonly zone: WorldZoneSpec;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly anchorZ: number;
  readonly group: Group;
  readonly roadGroup: Group | null;
  readonly colliders: readonly CircleCollider[];
  readonly clearZones: readonly CircleCollider[];
  readonly banners: readonly AnimatedBanner[];
  readonly occluders: readonly CameraOccluder[];
  readonly occluderProxy: InstancedMesh | null;
  state: "entering" | "steady" | "exiting";
  animT: number;
  currentScaleXZ: number;
  currentScaleY: number;
  currentOffsetY: number;
}

interface VillageTrophyEntry {
  readonly villageId: string;
  readonly sig: string;
  readonly group: Group;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly anchorZ: number;
  readonly colliders: readonly CircleCollider[];
  readonly clearZones: readonly CircleCollider[];
  readonly occluders: readonly CameraOccluder[];
  readonly occluderProxy: InstancedMesh | null;
  readonly streetlampAnchors: readonly Vector3[];
  readonly ownedMaterials: MeshStandardMaterial[];
  readonly lanternArch: ProceduralLanternArchHandle | null;
  readonly statueOrnament: TrophyMonumentOrnamentHandle | null;
  readonly statuePos: { readonly x: number; readonly y: number; readonly z: number } | null;
  state: "entering" | "steady";
  animT: number;
}

export interface DynamicLayersState {
  outpostLayerPrimed: boolean;
  trophyLayerPrimed: boolean;
  outpostEntries: Map<string, OutpostEntry>;
  villageTrophyEntries: Map<string, VillageTrophyEntry>;
  hiddenStaticPropMatrices: Map<InstancedMesh<BufferGeometry, Material<MaterialEventMap> | Material<MaterialEventMap>[]>, Map<number, Float32Array<ArrayBufferLike>>>;
  tmpHideMat: Matrix4;
  tmpHideZeroMat: Matrix4;
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initDynamicLayersState(ctx: SceneContext): void {
  ctx.dynamicLayers.outpostLayerPrimed = false;
  ctx.dynamicLayers.trophyLayerPrimed = false;
  ctx.dynamicLayers.outpostEntries = new Map<string, OutpostEntry>();
  ctx.dynamicLayers.villageTrophyEntries = new Map<string, VillageTrophyEntry>();
  // 동적 캠프 반경과 겹쳐 일시 숨김 처리된 정적 GLB(수목·소품) 인스턴스의 원본 행렬 백업
  ctx.dynamicLayers.hiddenStaticPropMatrices = new Map<InstancedMesh, Map<number, Float32Array>>();
  ctx.dynamicLayers.tmpHideMat = new Matrix4();
  ctx.dynamicLayers.tmpHideZeroMat = new Matrix4().makeScale(0, 0, 0);
}

function buildOccluderProxy(ctx: SceneContext, list: readonly CameraOccluder[], name: string): InstancedMesh | null {
  const { matInvisibleHit } = ctx.materials;
  const { districtHitGeo } = ctx.signage;
  const filtered = list.filter((occ) => occ.kind !== "foliage");
  if (filtered.length === 0) return null;
  const proxyInst = new InstancedMesh(districtHitGeo, matInvisibleHit, filtered.length);
  proxyInst.name = name;
  proxyInst.userData["kind"] = "camera-occluder";
  const occDummy = new Object3D();
  for (let i = 0; i < filtered.length; i += 1) {
    const occ = filtered[i]!;
    const minY = occ.minY ?? 0;
    const gy = Math.max(0, getTerrainBaseHeight(ctx, occ.x, occ.z));
    const spanY = Math.max(0.25, occ.height - minY);
    occDummy.position.set(occ.x, gy + minY, occ.z);
    occDummy.rotation.set(0, 0, 0);
    occDummy.scale.set(occ.radius, spanY, occ.radius);
    occDummy.updateMatrix();
    proxyInst.setMatrixAt(i, occDummy.matrix);
  }
  proxyInst.instanceMatrix.needsUpdate = true;
  proxyInst.computeBoundingBox();
  proxyInst.computeBoundingSphere();
  return proxyInst;
}

function computeOutpostSig(zone: WorldZoneSpec, ownerVillage: WorldVillageSpec | undefined): string {
  const ownerPos = ownerVillage ? `${ownerVillage.x}:${ownerVillage.z}` : "plaza";
  return `${zone.id}:${zone.x}:${zone.z}:${zone.roofTone}:${zone.fullWorkshop !== false ? 1 : 0}:${ownerPos}`;
}

function buildOutpostEntry(
  ctx: SceneContext,
  zone: WorldZoneSpec,
  villages: readonly WorldVillageSpec[],
  animateEntrance: boolean,
): OutpostEntry {
  const { assetRegistry, dynamicOutpostGroup, options } = ctx.core;
  const {
    matAccentBase, matBrass, matIron, matLanternGlass, matParchment, matPlaster, matScreen, matStone, matStoneDark,
    matTimber, matWood,
  } = ctx.materials;
  const { customizerClearableObjects } = ctx.customizer;
  const ownerVillage = zone.commodoreId ? villages.find((v) => v.commodoreId === zone.commodoreId) : undefined;
  const sig = computeOutpostSig(zone, ownerVillage);
  const toneHex = TONE_ROOF_HEX[zone.roofTone];
  const anchorX = zone.x;
  const anchorZ = zone.z;
  const anchorY = getTerrainBaseHeight(ctx, anchorX, anchorZ);

  const group = new Group();
  group.name = `outpost-entry:${zone.id}`;
  group.position.set(anchorX, anchorY, anchorZ);

  const innerGroup = new Group();
  innerGroup.position.set(-anchorX, -anchorY, -anchorZ);
  group.add(innerGroup);

  const b = createInstancedBucketBuilder();
  const localColliders: CircleCollider[] = [];
  const localClearZones: CircleCollider[] = [];
  const localBanners: AnimatedBanner[] = [];
  const localOccluders: CameraOccluder[] = [];

  const addLocalClear = (x: number, z: number, r: number): void => {
    localClearZones.push({ x, z, r });
  };
  const addLocalOccluder = (
    x: number,
    z: number,
    radius: number,
    height: number,
    minY?: number,
    kind?: CameraOccluder["kind"],
  ): void => {
    localOccluders.push({
      x,
      z,
      radius,
      height,
      ...(minY !== undefined ? { minY } : {}),
      ...(kind !== undefined ? { kind } : {}),
    });
  };

  // 1. 하프팀버 공방 오두막
  const cx = zone.x - 2.15;
  const cz = zone.z - 2.35;
  const cgy = getTerrainBaseHeight(ctx, cx, cz);
  const faceYaw = Math.atan2(-cx, -cz) * 0.25 + 0.22;
  b.withFrame(cx, cgy, cz, faceYaw, 1, () => {
    b.addBox(matStone, [0, 0.12, 0], [2.95, 0.24, 2.45], undefined, { receiveShadow: true, color: houseTint.footing });
    b.addBox(matPlaster, [0, 1.10, 0], [2.68, 1.75, 2.18], undefined, { castShadow: true, receiveShadow: true, color: houseTint.plaster });
    for (const px of [-1.33, 1.33]) {
      for (const pz of [-1.08, 1.08]) {
        b.addBox(matTimber, [px, 1.10, pz], [1.76, 0.17, 0.17], [0, 0, Math.PI / 2]);
      }
    }
    // 가로보 양 끝이 경사진 기와를 뚫지 않도록 보 윗면을 박공 시작점 아래에 둔다.
    b.addBox(matTimber, [0, 1.90, 0], [2.81, 0.15, 2.38]);
    // 문 앞의 발판과 조작 공간을 남기고 아치와 널판을 벽에 붙인다.
    const round = [Math.PI / 2, 0, 0] as const;
    b.addCylinder(matWood, [-0.48, 1.24, 1.10], [0.94, 0.15, 0.94], round);
    b.addBox(matWood, [-0.48, 0.74, 1.11], [0.94, 1.02, 0.15]);
    b.addCylinder(matAccentBase, [-0.48, 1.24, 1.17], [0.75, 0.10, 0.75], round, { color: 0xce7131 });
    for (let i = -2; i <= 2; i++) {
      b.addBox(matAccentBase, [-0.48 + i * 0.15, 0.74, 1.20], [0.144, 1, 0.08], undefined, {
        color: i % 2 ? 0xb45527 : 0xcb6829,
      });
    }
    b.addSphere(matBrass, [-0.21, 0.88, 1.26], [0.11, 0.11, 0.11]);
    b.addBox(matStoneDark, [-0.48, 0.08, 1.32], [1.04, 0.16, 0.49]);
    addFramedWindow(ctx, b, 0.56, 1.16, 1.10);
    for (const side of [-1, 1]) {
      addFramedWindow(ctx, b, side * 1.34, 1.12, 0, side * Math.PI / 2, 0.86, false);
      b.addBox(matAccentBase, [0.56 + side * 0.47, 1.16, 1.13], [0.16, 0.80, 0.10], undefined, { color: toneHex });
      for (let i = -2; i <= 2; i++) {
        b.addBox(matAccentBase, [side * 1.33, 0.36, i * 0.43], [0.17, 0.23, 0.41], undefined, {
          color: i % 2 ? 0xd39871 : 0xf1c594,
        });
      }
    }
    addHouseRoof(ctx, b, matPlaster, { y: 1.98, width: 2.68, depth: 2.18, rise: 1.31, eave: 0.26, color: toneHex });
    b.addCylinder(matWood, [0, 2.42, 1.16], [0.67, 0.12, 0.67], round);
    b.addCylinder(matLanternGlass, [0, 2.42, 1.23], [0.50, 0.08, 0.50], round);
    for (const angle of [0, Math.PI / 2]) {
      b.addBox(matWood, [0, 2.42, 1.28], [0.06, 0.53, 0.05], [0, 0, angle]);
    }
    for (const side of [-1, 1]) {
      // 박공은 기존 물매를 따르고 마지막 기와 줄만 완만하게 뻗는다.
      b.addBox(matWood, [side * 0.80, 2.46, 1.37], [2.31, 0.16, 0.12], [0, 0, -side * 0.774]);
      for (let i = -4; i <= 4; i++) {
        b.addBox(matAccentBase, [side * 1.59, 1.81, i * 0.30], [0.48, 0.16, 0.296],
          [0, 0, -side * 0.42], { color: toneHex, castShadow: true });
      }
    }
    b.addBox(matAccentBase, [0.85, 2.78, -0.45], [0.40, 1.08, 0.40], undefined, { color: 0xb15b36, castShadow: true });
    b.addBox(matStone, [0.85, 3.32, -0.45], [0.53, 0.14, 0.53]);
  });
  addContactShadow(ctx, b, cx, cz, 2.05, 1.85);
  addLocalClear(cx, cz, 2.25);
  addLocalOccluder(cx, cz, 1.85, 3.4, 0, "building");
  localColliders.push({ x: cx, z: cz, r: 1.78 });

  // 2. 캠프 상징 컬러 깃발
  const fx = zone.x + 2.35;
  const fz = zone.z - 2.45;
  const fgy = getTerrainBaseHeight(ctx, fx, fz);
  b.addCylinder(matWood, [fx, fgy + 1.42, fz], [0.13, 2.85, 0.13], undefined, { tapered: true });
  b.addOctahedron(matBrass, [fx, fgy + 2.88, fz], [0.207, 0.273, 0.207]);
  localBanners.push({
    x: fx,
    y: fgy + 2.52,
    z: fz,
    baseRotY: 0.15,
    phase: fx * 0.27 + fz * 0.19,
    colorHex: toneHex,
    width: 0.92,
    height: 0.46,
    outpostId: zone.id,
  });

  // 3. 4족 오크 작전 브리핑 테이블
  const tx = zone.x + 0.55;
  const tz = zone.z - 0.45;
  const tgy = getTerrainBaseHeight(ctx, tx, tz);
  b.withFrame(tx, tgy, tz, 0, 1, () => {
    b.addCylinder(matWood, [0, 0.64, 0], [1.92, 0.10, 1.92], undefined, { receiveShadow: true });
    for (let l = 0; l < 4; l += 1) {
      const la = (l / 4) * Math.PI * 2 + Math.PI * 0.25;
      b.addCylinder(matTimber, [Math.cos(la) * 0.62, 0.31, Math.sin(la) * 0.62], [0.12, 0.62, 0.12]);
    }
    b.withFrame(0, 0.7, 0, 0.18, 1, () => {
      b.addBox(matParchment, [0, 0, 0], [1.02, 0.03, 0.76]);
      for (const end of [-1, 1]) {
        b.addCylinder(matParchment, [end * 0.506, 0.03, 0], [0.082, 0.768, 0.082], [Math.PI / 2, 0, 0]);
      }
    });
    b.addCone(matAccentBase, [-0.18, 0.78, 0.08], [0.11, 0.14, 0.11], undefined, { color: toneHex });
    b.addCylinder(matBrass, [0.22, 0.76, -0.12], [0.09, 0.11, 0.09]);
    b.addCylinder(matLanternGlass, [-0.52, 0.78, -0.35], [0.16, 0.18, 0.16]);
  });
  localColliders.push({ x: tx, z: tz, r: 0.92 });
  addLocalClear(tx, tz, 1.15);

  // 4. 공방 전문 설비
  if (zone.fullWorkshop !== false) {
    const ax = zone.x - 3.25;
    const az = zone.z + 0.95;
    const agy = getTerrainBaseHeight(ctx, ax, az);
    b.withFrame(ax, agy, az, 0.38, 1, () => {
      b.addCylinder(matWood, [0, 0.26, 0], [0.96, 0.52, 0.96], undefined, { tapered: true });
      b.addBox(matIron, [0, 0.58, 0], [0.48, 0.12, 0.30]);
      b.addBox(matIron, [0, 0.70, 0], [0.263, 0.14, 0.22]);
      for (const side of [-1, 1]) {
        b.addBox(matIron, [side * 0.148, 0.765, 0], [0.13, 0.094, 0.224], [0, 0, side * 0.697]);
      }
      b.addBox(matIron, [0, 0.82, 0], [0.56, 0.14, 0.26]);
      b.addCone(matIron, [0.42, 0.82, 0], [0.22, 0.34, 0.22], [0, 0, -Math.PI * 0.5]);
    });
    localColliders.push({ x: ax, z: az, r: 0.65 });
    addLocalClear(ax, az, 0.95);

    const rx = zone.x + 3.15;
    const rz = zone.z + 0.45;
    const rgy = getTerrainBaseHeight(ctx, rx, rz);
    b.withFrame(rx, rgy, rz, -0.62, 1, () => {
      b.addBox(matWood, [0, 0.62, 0], [1.12, 0.08, 0.68]);
      for (const lx of [-0.46, 0.46]) {
        for (const lz of [-0.24, 0.24]) {
          b.addBox(matTimber, [lx, 0.31, lz], [0.07, 0.62, 0.07]);
        }
      }
      b.addBox(matStone, [0, 0.92, -0.06], [0.66, 0.54, 0.46]);
      b.addBox(matScreen, [0, 0.93, 0.16], [0.52, 0.38, 0.05]);
      b.addBox(matIron, [0, 0.68, 0.22], [0.48, 0.04, 0.18]);
      for (let row = 0; row < 3; row += 1) {
        b.addBox(matStone, [0, 0.704, 0.198 + row * 0.043], [0.394 - row * 0.019, 0.011, 0.027]);
      }
      b.addBox(matIron, [0, 0.932, 0.16], [0.557, 0.414, 0.035]);
    });
    localColliders.push({ x: rx, z: rz, r: 0.72 });
    addLocalClear(rx, rz, 1.05);
  } else {
    const ox = zone.x + 2.75;
    const oz = zone.z + 0.95;
    const ogy = getTerrainBaseHeight(ctx, ox, oz);
    b.withFrame(ox, ogy, oz, 0.45, 1, () => {
      for (let k = 0; k < 3; k += 1) {
        const ka = (k / 3) * Math.PI * 2;
        b.addCylinder(matTimber, [Math.cos(ka) * 0.22, 0.48, Math.sin(ka) * 0.22], [0.06, 1.05, 0.06], [-Math.sin(ka) * 0.26, 0, Math.cos(ka) * 0.26]);
      }
      // 삼각대 머리, 경통과 대물렌즈를 하나의 광축으로 연결한다.
      b.addCylinder(matIron, [0, 0.967, 0], [0.261, 0.16, 0.261]);
      const tilt = 1.05;
      b.addCylinder(matBrass, [0, 1.12, 0.05], [0.244, 1.08, 0.244], [tilt + Math.PI, 0, 0], { tapered: true });
      b.addCylinder(matIron, [0, 1.36, 0.468], [0.28, 0.131, 0.28], [tilt, 0, 0]);
      b.addCylinder(matScreen, [0, 1.397, 0.532], [0.235, 0.028, 0.235], [tilt, 0, 0]);
      b.addBox(matWood, [-0.78, 0.21, 0.22], [0.58, 0.42, 0.48]);
      b.addBox(matAccentBase, [-0.78, 0.46, 0.22], [0.32, 0.08, 0.24], undefined, { color: toneHex });
    });
    localColliders.push({ x: ox, z: oz, r: 0.72 });
    addLocalClear(ox, oz, 1.05);
  }

  // 5. 울타리 · 가로등 · 덤불·바위 군락 (로컬 버킷·로컬 클리어존에만 기록)
  {
    const fAx = zone.x - 4.2;
    const fAz = zone.z - 4.1;
    const fBx = zone.x + 1.4;
    const fBz = zone.z - 4.4;
    addFenceRun(ctx, b, fAx, fAz, fBx, fBz, 4, addLocalClear);
  }

  {
    const lx = zone.x + 1.95;
    const lz = zone.z - 2.1;
    const armYaw = -0.5;
    const lgy = getTerrainBaseHeight(ctx, lx, lz);
    if (lgy >= 0.05) {
      if (assetRegistry.hasCustomModel("streetlamp")) {
        const lampGroup = new Group();
        lampGroup.position.set(lx, lgy, lz);
        lampGroup.rotation.y = armYaw;
        assetRegistry.mountSlot({
          slot: "streetlamp",
          container: lampGroup,
          castShadow: false,
          receiveShadow: true,
          mountFallback: () => {},
          onMounted: () => markPropBatchesDirty(ctx),
        });
        innerGroup.add(lampGroup);
        const clearEntry: CustomizerClearableObject = {
          obj: lampGroup,
          x: lx,
          z: lz,
          mode: "tallProp",
          ownerId: zone.id,
        };
        customizerClearableObjects.push(clearEntry);
        if (ctx.customizer.customizerGlbClearActive) {
          applyCustomizerClearanceForObject(ctx, clearEntry);
        }
      } else {
        b.withFrame(lx, lgy, lz, armYaw, 1, () => {
          b.addCylinder(matIron, [0, 0.12, 0], [0.38, 0.24, 0.38], undefined, { tapered: true });
          b.addCylinder(matIron, [0, 1.24, 0], [0.15, 2.25, 0.15], undefined, { tapered: true });
          b.addBox(matIron, [0, 2.34, 0.24], [0.06, 0.06, 0.58], [-0.14, 0, 0]);
          b.addBox(matIron, [0, 2.15, 0.14], [0.045, 0.36, 0.045], [0.65, 0, 0]);
          b.addCone(matIron, [0, 2.24, 0.48], [0.38, 0.16, 0.38]);
          b.addCylinder(matLanternGlass, [0, 2.08, 0.48], [0.24, 0.24, 0.24]);
          b.addCylinder(matIron, [0, 1.94, 0.48], [0.18, 0.06, 0.18], undefined, { tapered: true });
        });
      }
      addContactShadow(ctx, b, lx, lz, 0.48, 0.48);
      addLocalClear(lx, lz, 0.68);
      addLocalOccluder(lx, lz, 0.30, 2.65, 0, "prop");
    }
  }

  {
    const bx = zone.x - 3.6;
    const bz = zone.z + 2.8;
    const bScale = 0.95;
    const bgy = getTerrainBaseHeight(ctx, bx, bz);
    if (bgy >= 0.05) {
      addBushFrame(ctx, b, bx, bgy, bz, bScale);
      addContactShadow(ctx, b, bx, bz, 0.88 * bScale, 0.78 * bScale);
      addLocalClear(bx, bz, 0.96 * bScale);
    }
  }

  const builtGroup = b.build(`outpost-structures:${zone.id}`);
  innerGroup.add(builtGroup);

  // 6. 마을 ↔ 캠프 연결 소형 흙길 리본 (지표면 밀착, 캠프 등퇴장 스케일과 분리)
  const roadSeg: RoadSegment = ownerVillage
    ? {
        ax: ownerVillage.x,
        az: ownerVillage.z,
        bx: zone.x,
        bz: zone.z,
        width: 1.15,
        curveAmp: 0.35,
        curvePhase: 0.5,
      }
    : {
        ax: 0,
        az: -1.2,
        bx: zone.x * 0.92,
        bz: zone.z * 0.92,
        width: 1.25,
        curveAmp: 0.55,
        curvePhase: -0.4,
      };
  const roadGroup = buildRoadRibbonMesh(ctx, [roadSeg], villages);
  if (roadGroup) {
    roadGroup.name = `outpost-road:${zone.id}`;
    dynamicOutpostGroup.add(roadGroup);
  }

  const occluderProxy = buildOccluderProxy(ctx, localOccluders, `outpost-occluder:${zone.id}`);
  if (occluderProxy) {
    dynamicOutpostGroup.add(occluderProxy);
  }

  const useAnim = animateEntrance && !(options?.isReducedMotion?.() ?? false);
  const entry: OutpostEntry = {
    id: zone.id,
    sig,
    zone,
    anchorX,
    anchorY,
    anchorZ,
    group,
    roadGroup,
    colliders: localColliders,
    clearZones: localClearZones,
    banners: localBanners,
    occluders: localOccluders,
    occluderProxy,
    state: useAnim ? "entering" : "steady",
    animT: useAnim ? 0 : 1,
    currentScaleXZ: useAnim ? 0.76 : 1,
    currentScaleY: useAnim ? 0.08 : 1,
    currentOffsetY: useAnim ? -0.18 : 0,
  };
  if (useAnim) {
    group.scale.set(0.76, 0.08, 0.76);
    group.position.set(anchorX, anchorY - 0.18, anchorZ);
  }
  dynamicOutpostGroup.add(group);
  options?.onAssetMounted?.(group);
  return entry;
}

export function disposeOutpostEntry(ctx: SceneContext, entry: OutpostEntry): void {
  const { dynamicOutpostGroup } = ctx.core;
  const { customizerClearableObjects, customizerHiddenObjects } = ctx.customizer;
  for (let i = customizerClearableObjects.length - 1; i >= 0; i -= 1) {
    const item = customizerClearableObjects[i]!;
    if (item.ownerId === entry.id) {
      customizerHiddenObjects.delete(item.obj);
      customizerClearableObjects.splice(i, 1);
    }
  }
  dynamicOutpostGroup.remove(entry.group);
  disposeObjectTree(entry.group);
  if (entry.roadGroup) {
    dynamicOutpostGroup.remove(entry.roadGroup);
    disposeObjectTree(entry.roadGroup);
  }
  if (entry.occluderProxy) {
    dynamicOutpostGroup.remove(entry.occluderProxy);
    entry.occluderProxy.dispose();
  }
}

function computeVillageTrophySig(v: WorldVillageSpec): string {
  const theme = resolveEffectiveVillageTheme(v);
  const trophyCount = Math.min(5, Math.max(0, v.completedObjectiveCount));
  const prCount = Math.max(0, v.deliverablePrCount ?? 0);
  const evidenceCount = Math.max(0, v.deliverableEvidenceCount ?? 0);
  const hasTrophyHallContent =
    v.completedObjectiveCount > 0
    || (v.openFollowupCount ?? 0) > 0
    || prCount > 0
    || evidenceCount > 0;
  const dSig = v.districts.map((d) => `${d.x}:${d.z}:${d.radius}`).join(",");
  return `${v.id}:${v.x}:${v.z}:${v.radius}:${v.gateAngle}:${v.tone}:${theme}:${v.overallTier}:${trophyCount}:${prCount}:${evidenceCount}:${hasTrophyHallContent ? 1 : 0}[${dSig}]`;
}

function buildVillageTrophyEntry(ctx: SceneContext, v: WorldVillageSpec, animateEntrance: boolean): VillageTrophyEntry | null {
  const { assetRegistry, dynamicTrophyGroup, meadowNightUniform, options } = ctx.core;
  const { matAccentBase, matBrass, matLanternGlass, matMarble, matStoneDark } = ctx.materials;
  const trophyCount = Math.min(5, Math.max(0, v.completedObjectiveCount));
  const hasTrophyHallContent =
    v.completedObjectiveCount > 0
    || (v.openFollowupCount ?? 0) > 0
    || (v.deliverablePrCount ?? 0) > 0
    || (v.deliverableEvidenceCount ?? 0) > 0;
  const hasArch = v.overallTier >= 3 || trophyCount >= 1;
  const hasStatue = (v.overallTier >= 5 || trophyCount >= 2 || hasTrophyHallContent) && assetRegistry.hasCustomModel("trophy-statue");
  if (trophyCount === 0 && !hasArch && !hasStatue) return null;

  const gy = getTerrainBaseHeight(ctx, v.x, v.z);
  if (gy < 0.05) return null;

  const sig = computeVillageTrophySig(v);
  const theme = resolveEffectiveVillageTheme(v);
  const toneHex = TONE_ROOF_HEX[v.tone];
  const gateCos = Math.cos(v.gateAngle);
  const gateSin = Math.sin(v.gateAngle);
  const gateFaceYaw = Math.atan2(gateCos, gateSin);
  const gateDist = villageGateRadius(v);
  const perpX = -gateSin;
  const perpZ = gateCos;
  const gateHalfW = 1.95;

  const anchorX = v.x + gateCos * gateDist;
  const anchorZ = v.z + gateSin * gateDist;
  const anchorY = getTerrainBaseHeight(ctx, anchorX, anchorZ);

  const group = new Group();
  group.name = `village-trophy:${v.id}`;
  group.position.set(anchorX, anchorY, anchorZ);
  const innerGroup = new Group();
  innerGroup.position.set(-anchorX, -anchorY, -anchorZ);
  group.add(innerGroup);

  const b = createInstancedBucketBuilder();
  const localColliders: CircleCollider[] = [];
  const localClearZones: CircleCollider[] = [];
  const localOccluders: CameraOccluder[] = [];
  const localLampAnchors: Vector3[] = [];
  const ownedMaterials: MeshStandardMaterial[] = [];

  // 3c. 황금 업적 기념비 (completedObjectiveCount > 0, 최대 5기): 마을 진입로 좌우 정렬
  for (let ti = 0; ti < trophyCount; ti += 1) {
    const side = ti % 2 === 0 ? 1 : -1;
    const rank = Math.floor(ti / 2);
    const forwardDist = gateDist + 1.45 + rank * 1.15;
    const lateralDist = gateHalfW + 1.25;
    const tx = v.x + gateCos * forwardDist + perpX * lateralDist * side;
    const tz = v.z + gateSin * forwardDist + perpZ * lateralDist * side;
    const ty = getTerrainBaseHeight(ctx, tx, tz);
    if (ty < 0.05) continue;

    const monumentScale = 0.88 + Math.min(0.24, ti * 0.05);
    b.withFrame(tx, ty, tz, gateFaceYaw, monumentScale, () => {
      b.addBox(matStoneDark, [0, 0.10, 0], [0.68, 0.20, 0.68], undefined, { receiveShadow: true });
      b.addBox(matMarble, [0, 0.28, 0], [0.52, 0.18, 0.52], undefined, { receiveShadow: true });
      // 기단의 굽과 기둥머리를 같은 황동으로 잇고 유리 받침 안에 원석을 끼운다.
      b.addCylinder(matBrass, [0, 0.432, 0], [0.469, 0.145, 0.469], undefined, { tapered: true, castShadow: true });
      b.addCylinder(matBrass, [0, 0.882, 0], [0.293, 0.822, 0.293], undefined, { tapered: true, castShadow: true });
      b.addCylinder(matBrass, [0, 1.286, 0], [0.379, 0.128, 0.379], [Math.PI, 0, 0], { tapered: true, castShadow: true });
      b.addCylinder(matLanternGlass, [0, 1.406, 0], [0.36, 0.119, 0.36], undefined, { tapered: true });
      b.addOctahedron(matAccentBase, [0, 1.64, 0], [0.28, 0.42, 0.28], undefined, { color: toneHex });
    });
    addContactShadow(ctx, b, tx, tz, 0.46 * monumentScale, 0.46 * monumentScale);
    localClearZones.push({ x: tx, z: tz, r: 0.72 * monumentScale });
  }

  // 3d. 업적 해금 3D 마을 랜드마크 (프로시저럴 lantern-arch / trophy-statue.glb)
  let lanternArchHandle: ProceduralLanternArchHandle | null = null;
  if (hasArch) {
    const sideLat = Math.min(4.0, Math.max(2.9, v.radius * 0.38));
    const archCandidates: readonly [number, number, number][] = [
      [v.x + perpX * sideLat + gateCos * (gateDist * 0.52), v.z + perpZ * sideLat + gateSin * (gateDist * 0.52), gateFaceYaw - 0.36],
      [v.x - perpX * sideLat + gateCos * (gateDist * 0.52), v.z - perpZ * sideLat + gateSin * (gateDist * 0.52), gateFaceYaw + 0.36],
      [v.x + perpX * (gateHalfW + 2.25) + gateCos * (gateDist + 1.45), v.z + perpZ * (gateHalfW + 2.25) + gateSin * (gateDist + 1.45), gateFaceYaw - 0.28],
      [v.x - perpX * (gateHalfW + 2.25) + gateCos * (gateDist + 1.45), v.z - perpZ * (gateHalfW + 2.25) + gateSin * (gateDist + 1.45), gateFaceYaw + 0.28],
    ];
    for (const [ax, az, aYaw] of archCandidates) {
      const ay = getTerrainBaseHeight(ctx, ax, az);
      if (ay < 0.05 || isInBrookChannel(ax, az, 1.4)) continue;
      const hitsDistrict = v.districts.some((d) => Math.hypot(ax - d.x, az - d.z) < d.radius * 0.76 + 1.15);
      if (hitsDistrict) continue;
      const builtArch = createProceduralLanternArch({ theme, phaseSeed: ax * 0.27 + az * 0.19 });
      builtArch.root.position.set(ax, ay, az);
      builtArch.root.rotation.y = aYaw;
      builtArch.update(0, meadowNightUniform.value, ctx.core.snowStrength, ctx.core.rainStrength, ctx.core.currentWeather);
      innerGroup.add(builtArch.root);
      assetRegistry.mountSlot({
        slot: "lantern-arch",
        container: builtArch.root,
        mountFallback: () => {},
        onMounted: () => markPropBatchesDirty(ctx),
      });
      lanternArchHandle = builtArch;
      // 아치는 가운데가 뚫려 있으므로 두 기둥 발밑에만 접지 그림자를 둔다.
      for (const side of [-1, 1]) {
        addContactShadow(ctx, b, ax + Math.cos(aYaw) * LANTERN_ARCH_FOOT_X * side, az - Math.sin(aYaw) * LANTERN_ARCH_FOOT_X * side, 0.40);
      }
      localClearZones.push({ x: ax, z: az, r: 1.85 });
      localLampAnchors.push(new Vector3(ax, ay + 2.35, az));
      break;
    }
  }

  let statuePos: { readonly x: number; readonly y: number; readonly z: number } | null = null;
  let statueOrnament: TrophyMonumentOrnamentHandle | null = null;
  if (hasStatue) {
    const statueCandidates = computeVillageTrophyStatueCandidates(v);
    let chosenStatue: readonly [number, number, number] | null = null;
    for (const [sx, sz] of statueCandidates) {
      const sy = getTerrainBaseHeight(ctx, sx, sz);
      if (sy < 0.05 || isInBrookChannel(sx, sz, 1.0)) continue;
      if (!isVillageTrophyStatueSpotClear(v, sx, sz)) continue;
      chosenStatue = [sx, sy, sz];
      break;
    }
    if (!chosenStatue) {
      for (const [sx, sz] of statueCandidates) {
        const sy = getTerrainBaseHeight(ctx, sx, sz);
        if (sy < 0.05 || isInBrookChannel(sx, sz, 0.8)) continue;
        const hitsDistrict = v.districts.some((d) => Math.hypot(sx - d.x, sz - d.z) < d.radius * 0.85 + 1.05);
        if (hitsDistrict) continue;
        chosenStatue = [sx, sy, sz];
        break;
      }
    }
    if (chosenStatue) {
      const [sx, sy, sz] = chosenStatue;
      // 정면 명판이 마을 진입 통로를 자연스럽게 바라보도록 좌·우측 배치에 맞춰 진입로 쪽으로 미세 정렬(~8°)
      const latProj = (sx - v.x) * perpX + (sz - v.z) * perpZ;
      const inwardSign = latProj < -0.25 ? 1 : latProj > 0.25 ? -1 : 0;
      const faceCos = Math.cos(0.14);
      const faceSin = Math.sin(0.14) * inwardSign;
      const statueYaw = Math.atan2(
        gateCos * faceCos + perpX * faceSin,
        gateSin * faceCos + perpZ * faceSin,
      );
      const statueGroup = new Group();
      statueGroup.position.set(sx, sy, sz);
      statueGroup.rotation.y = statueYaw;
      assetRegistry.mountSlot({
        slot: "trophy-statue",
        container: statueGroup,
        targetHeight: INSTANCED_SLOT_TARGET_HEIGHTS["trophy-statue"],
        castShadow: true,
        receiveShadow: true,
        mountFallback: () => {},
        onMounted: () => markPropBatchesDirty(ctx),
      });
      const ornament = createTrophyMonumentOrnament({
        completedCount: v.completedObjectiveCount,
        prCount: v.deliverablePrCount ?? 0,
        evidenceCount: v.deliverableEvidenceCount ?? 0,
        overallTier: v.overallTier,
        toneHex,
      });
      ornament.update(0, meadowNightUniform.value, ctx.core.snowStrength);
      statueGroup.add(ornament.root);
      statueOrnament = ornament;
      innerGroup.add(statueGroup);
      addContactShadow(ctx, b, sx, sz, 0.96, 0.96);
      localClearZones.push({ x: sx, z: sz, r: 1.35 });
      localColliders.push({ x: sx, z: sz, r: 0.72 });
      localOccluders.push({ x: sx, z: sz, radius: 0.72, height: 2.45, minY: 0, kind: "prop" });
      statuePos = { x: sx, y: sy, z: sz };
    }
  }

  const builtMonuments = b.build(`village-trophies:${v.id}`);
  innerGroup.add(builtMonuments);

  const occluderProxy = buildOccluderProxy(ctx, localOccluders, `trophy-occluder:${v.id}`);
  if (occluderProxy) {
    dynamicTrophyGroup.add(occluderProxy);
  }

  const useAnim = animateEntrance && !(options?.isReducedMotion?.() ?? false);
  if (useAnim) {
    group.scale.set(0.86, 0.16, 0.86);
    group.position.set(anchorX, anchorY - 0.10, anchorZ);
  }
  dynamicTrophyGroup.add(group);
  options?.onAssetMounted?.(group);

  return {
    villageId: v.id,
    sig,
    group,
    anchorX,
    anchorY,
    anchorZ,
    colliders: localColliders,
    clearZones: localClearZones,
    occluders: localOccluders,
    occluderProxy,
    streetlampAnchors: localLampAnchors,
    ownedMaterials,
    lanternArch: lanternArchHandle,
    statueOrnament,
    statuePos,
    state: useAnim ? "entering" : "steady",
    animT: useAnim ? 0 : 1,
  };
}

export function disposeVillageTrophyEntry(ctx: SceneContext, entry: VillageTrophyEntry): void {
  const { dynamicTrophyGroup } = ctx.core;
  entry.lanternArch?.dispose();
  entry.statueOrnament?.dispose();
  dynamicTrophyGroup.remove(entry.group);
  disposeObjectTree(entry.group);
  if (entry.occluderProxy) {
    dynamicTrophyGroup.remove(entry.occluderProxy);
    entry.occluderProxy.dispose();
  }
  for (const mat of entry.ownedMaterials) {
    mat.dispose();
  }
  entry.ownedMaterials.length = 0;
}

function collectDynamicClearZones(ctx: SceneContext): CircleCollider[] {
  const { outpostEntries, villageTrophyEntries } = ctx.dynamicLayers;
  const list: CircleCollider[] = [];
  for (const entry of outpostEntries.values()) {
    for (let i = 0; i < entry.clearZones.length; i += 1) list.push(entry.clearZones[i]!);
    for (let i = 0; i < entry.colliders.length; i += 1) {
      const c = entry.colliders[i]!;
      list.push({ x: c.x, z: c.z, r: c.r + 0.24 });
    }
  }
  for (const entry of villageTrophyEntries.values()) {
    for (let i = 0; i < entry.clearZones.length; i += 1) list.push(entry.clearZones[i]!);
    for (let i = 0; i < entry.colliders.length; i += 1) {
      const c = entry.colliders[i]!;
      list.push({ x: c.x, z: c.z, r: c.r + 0.24 });
    }
  }
  return list;
}

function applyDynamicVegetationMasks(ctx: SceneContext): void {
  const clearZones = collectDynamicClearZones(ctx);
  setFoliageClearZones(ctx.vegetation.grassTiles, clearZones);
  setFoliageClearZones(ctx.vegetation.flowerTiles, clearZones);
}

export function hideOverlappingStaticPropsForMesh(ctx: SceneContext, mesh: InstancedMesh): void {
  const { hiddenStaticPropMatrices, outpostEntries, tmpHideMat, tmpHideZeroMat } = ctx.dynamicLayers;
  const { customizerHiddenGlbMatrices } = ctx.customizer;
  if (outpostEntries.size === 0) return;
  const count = mesh.count;
  if (count <= 0) return;
  let savedMap = hiddenStaticPropMatrices.get(mesh);
  const custHidden = customizerHiddenGlbMatrices.get(mesh);
  let dirty = false;
  for (let i = 0; i < count; i += 1) {
    if (savedMap?.has(i)) continue;
    const custOrig = custHidden?.get(i);
    if (custOrig) {
      tmpHideMat.fromArray(custOrig);
    } else {
      mesh.getMatrixAt(i, tmpHideMat);
    }
    const px = tmpHideMat.elements[12]!;
    const pz = tmpHideMat.elements[14]!;
    let insideOutpost = false;
    for (const entry of outpostEntries.values()) {
      const dx = px - entry.anchorX;
      const dz = pz - entry.anchorZ;
      if (dx * dx + dz * dz < 6.2 * 6.2) {
        insideOutpost = true;
        break;
      }
    }
    if (insideOutpost) {
      if (!savedMap) {
        savedMap = new Map();
        hiddenStaticPropMatrices.set(mesh, savedMap);
      }
      savedMap.set(i, new Float32Array(tmpHideMat.elements));
      if (custHidden) {
        custHidden.delete(i);
        if (custHidden.size === 0) customizerHiddenGlbMatrices.delete(mesh);
      }
      mesh.setMatrixAt(i, tmpHideZeroMat);
      dirty = true;
    }
  }
  if (dirty) mesh.instanceMatrix.needsUpdate = true;
}

function syncOutpostStaticPropHiding(ctx: SceneContext): void {
  const { hiddenStaticPropMatrices, outpostEntries, tmpHideMat } = ctx.dynamicLayers;
  const { customizerGlbClearGroups, customizerHiddenGlbMatrices } = ctx.customizer;
  const { lodInstancedMeshes } = ctx.lod;
  // 1) 더 이상 캠프와 겹치지 않는 정적 GLB 인스턴스 복원
  for (const [mesh, savedMap] of [...hiddenStaticPropMatrices.entries()]) {
    let dirty = false;
    for (const [idx, origElements] of [...savedMap.entries()]) {
      const px = origElements[12]!;
      const pz = origElements[14]!;
      let stillBlocked = false;
      for (const entry of outpostEntries.values()) {
        const dx = px - entry.anchorX;
        const dz = pz - entry.anchorZ;
        if (dx * dx + dz * dz < 6.2 * 6.2) {
          stillBlocked = true;
          break;
        }
      }
      if (!stillBlocked) {
        const matchedGroup = customizerGlbClearGroups.find((entry) => entry.meshes.includes(mesh));
        if (
          ctx.customizer.customizerGlbClearActive
          && matchedGroup
          && isPointInCustomizerClearance(
            px,
            pz,
            ctx.customizer.customizerGlbSubjX,
            ctx.customizer.customizerGlbSubjZ,
            ctx.customizer.customizerGlbCamX,
            ctx.customizer.customizerGlbCamZ,
            matchedGroup.mode,
          )
        ) {
          let custMap = customizerHiddenGlbMatrices.get(mesh);
          if (!custMap) {
            custMap = new Map();
            customizerHiddenGlbMatrices.set(mesh, custMap);
          }
          custMap.set(idx, origElements);
        } else {
          tmpHideMat.fromArray(origElements);
          mesh.setMatrixAt(idx, tmpHideMat);
          dirty = true;
        }
        savedMap.delete(idx);
      }
    }
    if (dirty) mesh.instanceMatrix.needsUpdate = true;
    if (savedMap.size === 0) hiddenStaticPropMatrices.delete(mesh);
  }

  // 2) 활성 캠프와 겹치는 정적 GLB(수목·소품)만 국소 숨김
  if (outpostEntries.size === 0) return;
  for (let i = 0; i < lodInstancedMeshes.length; i += 1) {
    const lodEntry = lodInstancedMeshes[i]!;
    if (lodEntry.category === "structure") continue;
    let nearAny = false;
    for (const op of outpostEntries.values()) {
      const dx = lodEntry.cx - op.anchorX;
      const dz = lodEntry.cz - op.anchorZ;
      const r = lodEntry.radius + 7.0;
      if (dx * dx + dz * dz <= r * r) {
        nearAny = true;
        break;
      }
    }
    if (nearAny) {
      hideOverlappingStaticPropsForMesh(ctx, lodEntry.mesh);
    }
  }
}

export function rebuildMergedDynamicState(ctx: SceneContext): void {
  const { navGrid } = ctx.core;
  const { streetlampAnchors, streetlampPoles } = ctx.architecture;
  const { outpostEntries, villageTrophyEntries } = ctx.dynamicLayers;
  const { bannerInstanced } = ctx.live;
  const dynamicColliders: CircleCollider[] = [];
  ctx.spatial.colliders = [...ctx.spatial.staticColliders];
  ctx.spatial.cameraOccluders = [...ctx.spatial.staticCameraOccluders];
  ctx.spatial.cameraOccluderObjects = [...ctx.spatial.staticCameraOccluderObjects];
  streetlampAnchors.length = 0;
  streetlampPoles.length = 0;
  for (let i = 0; i < ctx.architecture.staticStreetlampAnchors.length; i += 1) {
    streetlampAnchors.push(ctx.architecture.staticStreetlampAnchors[i]!);
  }
  ctx.live.animatedBanners = [...ctx.live.staticAnimatedBanners];

  for (const entry of outpostEntries.values()) {
    if (entry.state !== "exiting") {
      for (let i = 0; i < entry.colliders.length; i += 1) {
        const c = entry.colliders[i]!;
        ctx.spatial.colliders.push(c);
        dynamicColliders.push(c);
      }
      for (let i = 0; i < entry.occluders.length; i += 1) {
        const occ = entry.occluders[i]!;
        ctx.spatial.cameraOccluders.push(
          occ.baseY !== undefined ? occ : { ...occ, baseY: getGroundHeight(ctx, occ.x, occ.z) },
        );
      }
      if (entry.occluderProxy) {
        ctx.spatial.cameraOccluderObjects.push(entry.occluderProxy);
      }
    }
    for (let i = 0; i < entry.banners.length; i += 1) {
      if (ctx.live.animatedBanners.length < MAX_ANIM_BANNERS) {
        ctx.live.animatedBanners.push(entry.banners[i]!);
      }
    }
  }

  for (const entry of villageTrophyEntries.values()) {
    for (let i = 0; i < entry.colliders.length; i += 1) {
      const c = entry.colliders[i]!;
      ctx.spatial.colliders.push(c);
      dynamicColliders.push(c);
    }
    for (let i = 0; i < entry.occluders.length; i += 1) {
      const occ = entry.occluders[i]!;
      ctx.spatial.cameraOccluders.push(
        occ.baseY !== undefined ? occ : { ...occ, baseY: getGroundHeight(ctx, occ.x, occ.z) },
      );
    }
    if (entry.occluderProxy) {
      ctx.spatial.cameraOccluderObjects.push(entry.occluderProxy);
    }
    for (let i = 0; i < entry.streetlampAnchors.length; i += 1) {
      streetlampAnchors.push(entry.streetlampAnchors[i]!);
    }
  }

  rebuildColliderSpatialIndex(ctx);
  rebuildOccluderSpatialIndex(ctx);
  navGrid.applyDynamicColliders(dynamicColliders, (x, z) => isOnDeck(ctx, x, z));

  const tmpInstColor = new Color();
  bannerInstanced.count = ctx.live.animatedBanners.length;
  for (let i = 0; i < ctx.live.animatedBanners.length; i += 1) {
    tmpInstColor.setHex(ctx.live.animatedBanners[i]!.colorHex);
    bannerInstanced.setColorAt(i, tmpInstColor);
  }
  if (bannerInstanced.instanceColor) bannerInstanced.instanceColor.needsUpdate = true;

  applyDynamicVegetationMasks(ctx);
  syncOutpostStaticPropHiding(ctx);
  markPropBatchesDirty(ctx);
}

export function syncOutposts(
  ctx: SceneContext,
  outpostZones: readonly WorldZoneSpec[],
  villages: readonly WorldVillageSpec[],
  skipEntranceAnim: boolean,
): boolean {
  const { options } = ctx.core;
  const { outpostEntries } = ctx.dynamicLayers;
  let changed = false;
  const nextById = new Map<string, WorldZoneSpec>();
  for (let i = 0; i < outpostZones.length; i += 1) {
    const z = outpostZones[i]!;
    nextById.set(z.id, z);
  }

  const reducedMotion = options?.isReducedMotion?.() ?? false;

  // 1) 사라진 캠프는 부드러운 퇴장 연출로 전환(감소 모션 시 즉시 제거)
  for (const [id, entry] of [...outpostEntries.entries()]) {
    if (!nextById.has(id)) {
      if (!ctx.dynamicLayers.outpostLayerPrimed || skipEntranceAnim || reducedMotion) {
        disposeOutpostEntry(ctx, entry);
        outpostEntries.delete(id);
        changed = true;
      } else if (entry.state !== "exiting") {
        entry.state = "exiting";
        entry.animT = 0;
        changed = true;
      }
    }
  }

  // 2) 신규·변경 캠프만 증분 생성
  for (const [id, zone] of nextById) {
    const ownerVillage = zone.commodoreId ? villages.find((v) => v.commodoreId === zone.commodoreId) : undefined;
    const nextSig = computeOutpostSig(zone, ownerVillage);
    const existing = outpostEntries.get(id);
    if (existing && existing.sig === nextSig) {
      if (existing.state === "exiting") {
        existing.state = "entering";
        existing.animT = Math.max(0, 1 - existing.animT);
        changed = true;
      }
      continue;
    }
    if (existing) {
      disposeOutpostEntry(ctx, existing);
      outpostEntries.delete(id);
    }
    const animateEntrance = ctx.dynamicLayers.outpostLayerPrimed && !skipEntranceAnim && !existing;
    const created = buildOutpostEntry(ctx, zone, villages, animateEntrance);
    outpostEntries.set(id, created);
    changed = true;
  }

  ctx.dynamicLayers.outpostLayerPrimed = true;
  return changed;
}

export function syncVillageTrophies(ctx: SceneContext, villages: readonly WorldVillageSpec[], skipEntranceAnim: boolean): boolean {
  const { villageTrophyEntries } = ctx.dynamicLayers;
  let changed = false;
  const activeIds = new Set<string>();

  for (let i = 0; i < villages.length; i += 1) {
    const v = villages[i]!;
    activeIds.add(v.id);
    const nextSig = computeVillageTrophySig(v);
    const existing = villageTrophyEntries.get(v.id);
    if (existing && existing.sig === nextSig) continue;

    if (existing) {
      disposeVillageTrophyEntry(ctx, existing);
      villageTrophyEntries.delete(v.id);
      changed = true;
    }
    const animateEntrance = ctx.dynamicLayers.trophyLayerPrimed && !skipEntranceAnim;
    const built = buildVillageTrophyEntry(ctx, v, animateEntrance);
    if (built) {
      villageTrophyEntries.set(v.id, built);
      changed = true;
    }
  }

  for (const [vid, entry] of [...villageTrophyEntries.entries()]) {
    if (!activeIds.has(vid)) {
      disposeVillageTrophyEntry(ctx, entry);
      villageTrophyEntries.delete(vid);
      changed = true;
    }
  }

  ctx.dynamicLayers.trophyLayerPrimed = true;
  return changed;
}

export function stepDynamicLayerAnimations(ctx: SceneContext, dt: number): void {
  const { outpostEntries, villageTrophyEntries } = ctx.dynamicLayers;
  if (outpostEntries.size === 0 && villageTrophyEntries.size === 0) return;
  const ENTER_DUR = 0.55;
  const EXIT_DUR = 0.40;
  let removedAny = false;

  for (const [id, entry] of outpostEntries) {
    if (entry.state === "entering") {
      entry.animT = Math.min(1, entry.animT + dt / ENTER_DUR);
      const t = entry.animT;
      const easeOut = 1 - Math.pow(1 - t, 3);
      const subtleSettle = Math.sin(t * Math.PI) * 0.03;
      entry.currentScaleXZ = 0.76 + (1 - 0.76) * easeOut + subtleSettle * 0.4;
      entry.currentScaleY = 0.08 + (1 - 0.08) * easeOut + subtleSettle;
      entry.currentOffsetY = -0.18 * (1 - easeOut);
      if (entry.animT >= 1) {
        entry.state = "steady";
        markPropBatchesDirty(ctx);
        entry.currentScaleXZ = 1;
        entry.currentScaleY = 1;
        entry.currentOffsetY = 0;
      }
      entry.group.scale.set(entry.currentScaleXZ, entry.currentScaleY, entry.currentScaleXZ);
      entry.group.position.set(entry.anchorX, entry.anchorY + entry.currentOffsetY, entry.anchorZ);
    } else if (entry.state === "exiting") {
      entry.animT = Math.min(1, entry.animT + dt / EXIT_DUR);
      const t = entry.animT;
      const easeIn = t * t * t;
      entry.currentScaleXZ = 1 - (1 - 0.76) * easeIn;
      entry.currentScaleY = Math.max(0.02, 1 - 0.96 * easeIn);
      entry.currentOffsetY = -0.20 * easeIn;
      entry.group.scale.set(entry.currentScaleXZ, entry.currentScaleY, entry.currentScaleXZ);
      entry.group.position.set(entry.anchorX, entry.anchorY + entry.currentOffsetY, entry.anchorZ);
      if (entry.animT >= 1) {
        disposeOutpostEntry(ctx, entry);
        outpostEntries.delete(id);
        removedAny = true;
      }
    }
  }

  for (const entry of villageTrophyEntries.values()) {
    if (entry.state === "entering") {
      entry.animT = Math.min(1, entry.animT + dt / ENTER_DUR);
      const easeOut = 1 - Math.pow(1 - entry.animT, 3);
      const sXZ = 0.86 + 0.14 * easeOut;
      const sY = 0.16 + 0.84 * easeOut;
      const offY = -0.10 * (1 - easeOut);
      if (entry.animT >= 1) {
        entry.state = "steady";
        markPropBatchesDirty(ctx);
        entry.group.scale.set(1, 1, 1);
        entry.group.position.set(entry.anchorX, entry.anchorY, entry.anchorZ);
      } else {
        entry.group.scale.set(sXZ, sY, sXZ);
        entry.group.position.set(entry.anchorX, entry.anchorY + offY, entry.anchorZ);
      }
    }
  }

  if (removedAny) {
    rebuildMergedDynamicState(ctx);
  }
}
