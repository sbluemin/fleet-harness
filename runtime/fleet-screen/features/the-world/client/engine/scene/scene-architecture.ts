/** 사령관 마을·Theater 구역·기타 구역 건축물과 구역 히트 타깃. */

import {
  BufferAttribute,
  type BufferGeometry,
  Color,
  Group,
  type Intersection,
  Mesh,
  type Object3D,
  PlaneGeometry,
  type Raycaster,
  Vector3,
} from "three";

import {
  computeVillageTrophyStatuePos,
  computeVillageWindmillPos,
  type WorldDistrictSpec,
  type WorldVillageSpec,
  type WorldZoneSpec,
} from "../../../shared/world-types.js";
import { type InstancedBucketBuilder, markSharedGeometry } from "../instanced-buckets.js";
import { createGateBannerTexture, createGatePlaqueTexture, createVillageSignTexture } from "../meadow-textures.js";
import type { WindowGroundGlowAnchor } from "../sky-and-lighting.js";
import type { WorldModelSlot } from "../world-asset-registry.js";
import { MAX_SMOKE_PUFFS, registerFlame } from "./scene-ambient.js";
import type { SceneContext } from "./scene-context.js";
import { addStorybookFlowerbed } from "./scene-flowerbeds.js";
import { districtRoofHeight, MAX_ROUTINE_WINDMILLS, registerBanner, registerCrystal } from "./scene-live-status.js";
import { hash2, isInBrookChannel, smoothstep } from "./scene-math.js";
import {
  addContactShadow,
  addFramedWindow,
  addHangingStreetlamp,
  addHouseRoof,
  addWindowLattice,
  addWoodenBench,
  houseTint,
} from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { minRoadDistance } from "./scene-road-query.js";
import { createOwnedSignMaterial, mountTexturedPlaque } from "./scene-signage.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import {
  addCameraOccluder,
  addGrassClearBox,
  addGrassClearZone,
  isInVillageEntranceSightCorridor,
} from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import { STARLIGHT_POND_POS, type StreetlampPoleAnchor } from "./scene-types.js";
import { addTree } from "./scene-vegetation.js";
import {
  type EffectiveVillageTheme,
  isStonePavedVillage,
  resolveDistrictRoofTintHex,
  resolveEffectiveVillageTheme,
  TONE_CRYSTAL_HEX,
  TONE_ROOF_HEX,
  VILLAGE_MASONRY,
  villageGateRadius,
} from "./scene-village-theme.js";

export interface ArchitectureState {
  /** 마을별 바닥판. 재건 묶음이 버려져도 남는다. */
  courtyards: Map<string, Courtyard>;
  customBladePivots: Object3D[];
  prevDistrictVisuals: Map<string, { tier: number; style: number; }>;
  staticStreetlampAnchors: Vector3[];
  districtHitGroup: Group;
  districtHitTargets: Object3D[];
  districtRaycastScratch: Intersection[];
  streetlampAnchors: Vector3[];
  streetlampPoles: StreetlampPoleAnchor[];
  lampGroundAnchors: Vector3[];
  campfireGroundAnchors: Vector3[];
  windowGroundAnchors: WindowGroundGlowAnchor[];
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initArchitectureState(ctx: SceneContext): void {
  ctx.architecture.courtyards = new Map();
  ctx.architecture.customBladePivots = [];
  ctx.architecture.prevDistrictVisuals = new Map<string, { tier: number; style: number }>();
  ctx.architecture.staticStreetlampAnchors = [];
  ctx.architecture.districtHitTargets = [];
  ctx.architecture.districtRaycastScratch = [];
  ctx.architecture.streetlampAnchors = [];
  ctx.architecture.streetlampPoles = [];
  ctx.architecture.lampGroundAnchors = [];
  ctx.architecture.campfireGroundAnchors = [];
  ctx.architecture.windowGroundAnchors = [];
}

/** 구역 레이캐스트 히트 그룹을 만든다. */
export function setupDistrictHitGroup(ctx: SceneContext): void {
  const districtHitGroup = (ctx.architecture.districtHitGroup = new Group());
  districtHitGroup.name = "the-world-district-hit-group";
  districtHitGroup.userData["kind"] = "district-hit-group";
}

// ─── 심시티 스타일 사령관 마을(Village) & Theater 구역(District Tier 0~5) 빌더 ──

/** 정문 안쪽 길과 구역 앞마당. 0이면 풀밭·이끼 낀 가장자리, 1이면 밟혀 다져진 길이다. */
function trodden(v: WorldVillageSpec, x: number, z: number): number {
  const gx = Math.cos(v.gateAngle) * (v.radius + 0.6);
  const gz = Math.sin(v.gateAngle) * (v.radius + 0.6);
  const wobble = Math.sin(x * 1.7 + v.x) * 0.16 + Math.cos(z * 1.9 - v.z) * 0.16 + Math.sin((x + z) * 3.1) * 0.08;
  // 지나는 길마다 (선분까지 거리 - 반폭)이 가장 작은 값을 고른다.
  const toPath = (bx: number, bz: number, half: number): number => {
    const t = Math.max(0, Math.min(1, (x * bx + z * bz) / (bx * bx + bz * bz)));
    return Math.hypot(x - bx * t, z - bz * t) - half;
  };
  let edge = Math.min(Math.hypot(x, z) - 2.35, toPath(gx, gz, 0.95));
  for (const d of v.districts) {
    const dx = d.x - v.x;
    const dz = d.z - v.z;
    edge = Math.min(edge, toPath(dx, dz, 0.62), Math.hypot(x - dx, z - dz) - d.radius * 0.76);
  }
  return 1 - smoothstep(-0.35, 0.75, edge + wobble);
}

/** 위 그릇 턱을 타고 넘은 뒤 아래 수반에 닿을 때까지 가늘어지는 여섯 줄기. */
function fountainSpill(ctx: SceneContext, b: InstancedBucketBuilder, x: number, z: number, small: boolean): void {
  const profile = small
    ? [[0.14, 0.85], [0.21, 0.87], [0.26, 0.82], [0.32, 0.65], [0.37, 0.32]] as const
    : [[0.36, 1.27], [0.47, 1.35], [0.56, 1.34], [0.62, 1.23], [0.69, 0.93], [0.74, 0.32]] as const;
  for (let i = 0; i < 6; i++) {
    b.withFrame(x, 0, z, i * Math.PI / 3, 1, () => {
      for (let j = 1; j < profile.length; j++) {
        const [r, y] = profile[j - 1]!;
        const [nextR, nextY] = profile[j]!;
        const width = (small ? 0.031 : 0.055) * (1 - j * 0.062);
        const length = Math.hypot(nextR - r, y - nextY);
        b.addCylinder(ctx.materials.matFountainSpill, [(r + nextR) / 2, (y + nextY) / 2, 0],
          [width, length + width * 0.32, width], [0, 0, Math.atan2(nextR - r, y - nextY)]);
      }
    });
  }
}

function buildDistrict(
  ctx: SceneContext,
  b: InstancedBucketBuilder,
  parent: Group,
  d: WorldDistrictSpec,
  villageTheme: EffectiveVillageTheme = "meadow",
  villageOverallTier = d.tier,
  districtIndex = 0,
): void {
  const { assetRegistry } = ctx.core;
  const {
    matAccentBase, matBark, matBlueprintEasel, matBrass, matCanvas, matFoliageBase, matInvisibleHit, matIron,
    matLanternGlass, matMarble, matPlaster, matPlasterWarm, matRoofBase, matSnowCap, matStone, matStoneDark,
    matTerracotta, matTimber, matWaterTile, matWood, matWoodLight,
  } = ctx.materials;
  const { districtHitGeo } = ctx.signage;
  const { districtHitGroup, lampGroundAnchors, streetlampAnchors, windowGroundAnchors } = ctx.architecture;
  const { matBellRope } = ctx.plaza;
  const { districtGitFlagAnchors } = ctx.live;
  const { smokePuffs } = ctx.ambient;
  const gy = getTerrainBaseHeight(ctx, d.x, d.z);
  if (gy < 0.05) return;

  const baseToneHex = TONE_ROOF_HEX[d.tone];
  const toneHex =
    villageTheme === "citadel"
      ? 0x5c53a6
      : villageTheme === "autumn"
        ? 0xc86a2c
        : villageTheme === "snow"
          ? 0x628bb8
          : baseToneHex;
  const districtRoofHex = resolveDistrictRoofTintHex(toneHex, districtIndex, d, villageOverallTier);
  const crystalHex = TONE_CRYSTAL_HEX[d.tone];
  const housePlaster = VILLAGE_MASONRY[villageTheme].plaster;
  const fitScale = Math.min(1.06, Math.max(0.76, d.radius / 2.65));
  const DISTRICT_VARIANT_SLOTS: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly [WorldModelSlot, WorldModelSlot, WorldModelSlot]>> = {
    1: ["district-tier1", "district-tier1-b", "district-tier1-c"],
    2: ["district-tier2", "district-tier2-b", "district-tier2-c"],
    3: ["district-tier3", "district-tier3-b", "district-tier3-c"],
    4: ["district-tier4", "district-tier4-b", "district-tier4-c"],
    5: ["district-tier5", "district-tier5-b", "district-tier5-c"],
  };
  const variantIdx = d.styleVariant ?? 0;
  const candidateSlot: WorldModelSlot | null =
    d.tier === 0
      ? "district-tier0"
      : d.tier >= 1 && d.tier <= 5
        ? DISTRICT_VARIANT_SLOTS[d.tier as 1 | 2 | 3 | 4 | 5][variantIdx]
        : null;
  const fallbackBaseSlot: WorldModelSlot | null =
    d.tier === 0
      ? "district-tier0"
      : d.tier >= 1 && d.tier <= 5
        ? DISTRICT_VARIANT_SLOTS[d.tier as 1 | 2 | 3 | 4 | 5][0]
        : null;
  const districtSlot: WorldModelSlot | null =
    candidateSlot && assetRegistry.hasCustomModel(candidateSlot)
      ? candidateSlot
      : fallbackBaseSlot && assetRegistry.hasCustomModel(fallbackBaseSlot)
        ? fallbackBaseSlot
        : null;
  const hasCustomDistrict = Boolean(districtSlot);

  // Tier 2~5 마을 굴뚝 연기 (1 draw call InstancedMesh 풀 공유, 최대 96개 퍼프 이내)
  const chimLocalX = variantIdx === 1 ? 0.62 : -0.78;
  const chimLocalZ = -0.46;
  if (d.tier >= 2 && d.tier <= 5 && smokePuffs.length + 3 <= MAX_SMOKE_PUFFS) {
    const cosR = Math.cos(d.rotationY);
    const sinR = Math.sin(d.rotationY);
    const chimWorldX = d.x + (chimLocalX * cosR + chimLocalZ * sinR) * fitScale;
    const chimWorldZ = d.z + (-chimLocalX * sinR + chimLocalZ * cosR) * fitScale;
    const chimBaseY =
      gy + (d.tier === 2 ? 2.85 : d.tier === 3 ? 3.85 : d.tier === 4 ? 4.95 : 5.55) * fitScale;
    const phaseOffset = hash2(d.x, d.z);
    for (let sp = 0; sp < 3; sp += 1) {
      smokePuffs.push({
        phase: (phaseOffset + sp / 3) % 1,
        baseX: chimWorldX,
        baseY: chimBaseY,
        baseZ: chimWorldZ,
        scale: d.tier >= 4 ? 0.84 : 0.72,
      });
    }
  }

  const districtMeta: Record<string, unknown> = {
    kind: "district",
    districtId: d.id,
    theaterId: d.theaterId,
    villageId: d.villageId,
    commodoreId: d.commodoreId,
    tier: d.tier,
    district: d,
  };

  if (hasCustomDistrict && districtSlot) {
    queueInstancedSlot(ctx, districtSlot, {
      x: d.x,
      y: gy,
      z: d.z,
      rotationY: d.rotationY,
      scale: fitScale,
      roofTintHex: districtRoofHex,
      wallTintHex: d.tier <= 3
        ? housePlaster[(districtIndex + Math.floor(hash2(d.x, d.z) * housePlaster.length)) % housePlaster.length]
        : VILLAGE_MASONRY[villageTheme].coping,
      userData: districtMeta,
    });
  } else b.withFrame(d.x, gy, d.z, d.rotationY, fitScale, () => {
    if (d.tier === 0) {
      // Tier 0 (확장 예정지): 코너 말뚝 4개 + 경계 로프 + 청사진 이젤 안내판 + 작은 깃대 + 이끼 바위
      const corner = 1.65;
      for (const cx of [-corner, corner]) {
        for (const cz of [-corner, corner]) {
          b.addCylinder(matBark, [cx, 0.34, cz], [0.16, 0.70, 0.16], undefined, { tapered: true, castShadow: true });
          b.addTorus(matBellRope, [cx, 0.50, cz], [0.15, 0.22, 0.15]);
        }
      }
      // 4개 말뚝을 잇는 자연스러운 처짐 경계 로프 (정면 +Z 중앙만 개방해 진입 가능한 확장 예정지 연출)
      const addRopeSpan = (ax: number, az: number, bx: number, bz: number) => {
        const midX = (ax + bx) * 0.5;
        const midZ = (az + bz) * 0.5;
        const halfLen = Math.hypot(bx - ax, bz - az) * 0.5;
        const segYaw = Math.atan2(bx - ax, bz - az);
        const sag = 0.085;
        const slope = Math.atan2(sag, halfLen);
        const lenSeg = Math.hypot(halfLen, sag) + 0.03;
        // 전반부(하강) + 후반부(상승) 2단 로프 처짐
        b.withFrame(midX, 0.50 - sag * 0.5, midZ, segYaw, 1, () => {
          b.addBox(matBellRope, [0, 0, -halfLen / 2], [0.045, 0.045, lenSeg], [slope, 0, 0]);
          b.addBox(matBellRope, [0, 0, halfLen / 2], [0.045, 0.045, lenSeg], [-slope, 0, 0]);
        });
      };
      addRopeSpan(-corner, corner, -corner, -corner); // 좌측
      addRopeSpan(-corner, -corner, corner, -corner); // 후면
      addRopeSpan(corner, -corner, corner, corner);   // 우측
      // 정면 입구 좌/우 짧은 보조 말뚝 + 개방 입구 로프 날개
      b.addCylinder(matBark, [-0.72, 0.27, corner], [0.10, 0.54, 0.10], undefined, { tapered: true });
      b.addCylinder(matBark, [0.72, 0.27, corner], [0.10, 0.54, 0.10], undefined, { tapered: true });
      addRopeSpan(-corner, corner, -0.72, corner);
      addRopeSpan(0.72, corner, corner, corner);

      // 목재 A-프레임 청사진 이젤 (좌중앙, 정면 광장을 향함)
      const ex = -0.48;
      const ez = -0.18;
      b.addBox(matTimber, [ex - 0.30, 0.62, ez + 0.14], [0.06, 1.32, 0.06], [-0.18, 0, -0.06], { castShadow: true });
      b.addBox(matTimber, [ex + 0.30, 0.62, ez + 0.14], [0.06, 1.32, 0.06], [-0.18, 0, 0.06], { castShadow: true });
      b.addBox(matTimber, [ex, 0.58, ez - 0.26], [0.06, 1.24, 0.06], [0.34, 0, 0], { castShadow: true });
      b.addBox(matWood, [ex, 0.66, ez + 0.16], [0.92, 0.07, 0.10], [-0.18, 0, 0]);
      b.addBox(matWoodLight, [ex, 0.96, ez + 0.09], [0.88, 0.64, 0.055], [-0.18, 0, 0], { castShadow: true });

      // 작은 페넌트 깃대
      b.addCylinder(matWood, [0.58, 0.95, -0.42], [0.09, 1.9, 0.09], undefined, { tapered: true });
      b.addSphere(matBrass, [0.58, 1.92, -0.42], [0.14, 0.14, 0.14]);
      // 바위 & 수풀 소품 (이젤과 비충돌)
      b.addDodeca(villageTheme === "snow" ? matSnowCap : matStone, [0.78, 0.16, 0.45], [0.64, 0.34, 0.52], [0.2, 0.7, 0.1], { flat: true, receiveShadow: true });
      b.addDodeca(matFoliageBase, [-1.05, 0.22, -0.78], [0.58, 0.42, 0.54], undefined, {
        color: villageTheme === "autumn" ? 0xe87b22 : villageTheme === "snow" ? 0x6ea8b0 : 0x5cc458,
      });
      return;
    }

    if (d.tier === 1) {
      // Tier 1 (개척 캠프): 사령관 색 줄무늬 삼각 천막 + 모닥불(천막과 충분한 간격) + 나무 표지판 + 통나무 의자
      addHouseRoof(ctx, b, matCanvas, { x: -0.22, y: 0.02, z: -0.42, width: 2.18, depth: 1.92, rise: 1.60, eave: 0, color: districtRoofHex });
      // 천막 입구 개구부
      b.addBox(matTimber, [-0.22, 0.55, 0.57], [0.68, 1.06, 0.11], undefined, { color: 0xab8193 });
      // 나무 표지판 (좌전면)
      b.addCylinder(matBark, [-1.22, 0.58, 0.96], [0.11, 1.18, 0.11], undefined, { tapered: true });
      b.addBox(matWoodLight, [-1.05, 0.96, 0.96], [0.68, 0.20, 0.06], [0, 0.24, 0]);
      // 모닥불 돌 테두리 + 장작 (우전면, 천막·통나무 의자와 비충돌)
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        b.addDodeca(i % 2 === 0 ? matStone : matStoneDark, [1.08 + Math.cos(a) * 0.40, 0.07, 0.88 + Math.sin(a) * 0.40], [0.25, 0.15, 0.23], undefined, { flat: true });
      }
      b.addCylinder(matBark, [1.08, 0.09, 0.88], [0.11, 0.56, 0.11], [0, 0.4, Math.PI * 0.5]);
      b.addCylinder(matBark, [1.08, 0.09, 0.88], [0.11, 0.56, 0.11], [0, -0.5, Math.PI * 0.5]);
      // 통나무 의자 + 보급 상자
      b.addCylinder(matWood, [0.12, 0.18, 1.42], [0.34, 0.36, 0.34]);
      b.addBox(matWood, [-1.24, 0.22, -0.42], [0.46, 0.44, 0.44]);
      return;
    }

    if (d.tier === 2) {
      // Tier 2 (작은 공방 마을): 1층 하프팀버 오두막 + L자 나무 울타리 + 화분 + 오크통
      b.addBox(matStone, [0, 0.11, -0.25], [2.25, 0.22, 1.88], undefined, { receiveShadow: true });
      b.addBox(matPlaster, [0, 0.88, -0.25], [2.04, 1.36, 1.68], undefined, { castShadow: true, receiveShadow: true, color: houseTint.plaster });
      for (const cx of [-1.00, 1.00]) {
        for (const cz of [-1.08, 0.58]) {
          b.addBox(matTimber, [cx, 0.88, cz], [1.36, 0.15, 0.15], [0, 0, Math.PI / 2]);
        }
      }
      b.addBox(matTimber, [0, 1.52, -0.25], [2.19, 0.14, 1.84]);
      b.addBox(matWood, [-0.40, 0.74, 0.60], [1.08, 0.62, 0.11], [0, 0, Math.PI / 2]);
      b.addSphere(matBrass, [-0.19, 0.68, 0.67], [0.08, 0.08, 0.08]);
      b.addBox(matStoneDark, [-0.40, 0.06, 0.82], [0.72, 0.12, 0.36]);
      addFramedWindow(ctx, b, 0.44, 0.92, 0.60, 0, 0.72, true);
      addHouseRoof(ctx, b, matPlaster, { y: 1.56, z: -0.25, width: 2.04, depth: 1.68, rise: 1.08, eave: 0.32, color: districtRoofHex });
      b.addBox(matStoneDark, [chimLocalX, 2.16, chimLocalZ], [0.34, 1.30, 0.34], undefined, { castShadow: true });

      // L자 나무 울타리
      for (const fx of [-1.55, -0.92, -0.28]) {
        b.addBox(matWood, [fx, 0.30, 1.32], [0.10, 0.60, 0.10]);
      }
      b.addBox(matWoodLight, [-0.92, 0.44, 1.32], [1.34, 0.07, 0.06]);
      b.addBox(matWoodLight, [-0.92, 0.24, 1.32], [1.34, 0.07, 0.06]);
      for (const fz of [0.65, 0.0, -0.68]) {
        b.addBox(matWood, [-1.55, 0.30, fz], [0.10, 0.60, 0.10]);
      }
      b.addBox(matWoodLight, [-1.55, 0.44, 0.32], [0.06, 0.07, 2.06]);

      // 화분 + 꽃 + 오크통
      b.addCylinder(matTerracotta, [0.98, 0.20, 0.98], [0.42, 0.38, 0.42], undefined, { tapered: true });
      b.addDodeca(matFoliageBase, [0.98, 0.46, 0.98], [0.46, 0.34, 0.46], undefined, { color: 0x5cc458 });
      b.addSphere(matAccentBase, [0.98, 0.58, 1.04], [0.14, 0.14, 0.14], undefined, { color: 0xf43f5e });
      b.addCylinder(matWood, [1.28, 0.26, 0.18], [0.44, 0.52, 0.44]);
      return;
    }

    if (d.tier === 3) {
      // Tier 3 (공방 지구): 2층 목조 공방(석조 1층 + 돌출 하프팀버 2층) + 조약돌 마당 + 가로등 + 화물상자/모루
      // 조약돌 바닥 패드
      b.addBox(matStone, [0, 0.03, 0.15], [3.55, 0.06, 3.35], undefined, { receiveShadow: true });
      // 1층 석조 작업실
      b.addBox(matStoneDark, [0, 0.60, -0.28], [2.25, 1.12, 1.85], undefined, { castShadow: true, receiveShadow: true, color: houseTint.footing });
      // 2층 돌출 하프팀버 공방
      b.addBox(matPlasterWarm, [0, 1.72, -0.28], [2.48, 1.16, 2.05], undefined, { castShadow: true, receiveShadow: true });
      for (const cx of [-1.22, 0, 1.22]) {
        for (const cz of [-1.29, 0.73]) {
          b.addBox(matTimber, [cx, 1.72, cz], [1.15, 0.14, 0.14], [0, 0, Math.PI / 2]);
        }
      }
      b.addBox(matTimber, [0, 1.16, -0.28], [2.66, 0.16, 2.21]);
      b.addBox(matTimber, [0, 2.28, -0.28], [2.66, 0.15, 2.21]);

      // 1층 공방 정문 + 차양
      b.addBox(matWood, [-0.36, 0.56, 0.66], [1.02, 0.72, 0.12], [0, 0, Math.PI / 2]);
      b.addBox(matRoofBase, [-0.36, 1.16, 0.98], [1.19, 0.12, 0.69], [0.24, 0, 0], { color: districtRoofHex });

      // 2층 쌍둥이 격자 창문
      addFramedWindow(ctx, b, -0.60, 1.76, 0.76, 0, 0.68, true);
      addFramedWindow(ctx, b, 0.60, 1.76, 0.76, 0, 0.68, true);
      addFramedWindow(ctx, b, 0.58, 0.68, 0.66, 0, 0.64, false);

      // 박공지붕 + 돌 굴뚝
      addHouseRoof(ctx, b, matPlasterWarm, { y: 2.30, z: -0.28, width: 2.48, depth: 2.05, rise: 1.27, eave: 0.34, color: districtRoofHex });
      b.addBox(matStoneDark, [chimLocalX, 3.04, chimLocalZ], [0.40, 1.54, 0.40], undefined, { castShadow: true });

      // 적재된 화물상자 & 오크통 & 소형 모루
      b.addBox(matWood, [-1.32, 0.25, 0.98], [0.50, 0.46, 0.46]);
      b.addBox(matWoodLight, [-1.24, 0.64, 0.94], [0.36, 0.34, 0.36], [0, 0.32, 0]);
      b.addCylinder(matWood, [-0.74, 0.28, 1.18], [0.42, 0.52, 0.42]);
      b.addCylinder(matBark, [0.76, 0.24, 1.18], [0.44, 0.44, 0.44]);
      b.addBox(matIron, [0.76, 0.52, 1.18], [0.44, 0.16, 0.24]);
      return;
    }

    if (d.tier === 4) {
      // Tier 4 (번화가 지구): 복층 석조 건물 + 미니 시계탑 + 중앙 분수 + 코너 가로수
      // 정형 석재 테라스 바닥
      b.addBox(matStone, [0, 0.05, 0.12], [3.85, 0.10, 3.65], undefined, { receiveShadow: true });
      b.addBox(matMarble, [0, 0.08, 1.12], [2.40, 0.06, 1.40], undefined, { receiveShadow: true });

      // 본관 복층 석조 건물
      b.addBox(matStone, [-0.22, 0.62, -0.42], [2.42, 1.14, 1.78], undefined, { castShadow: true, receiveShadow: true, color: houseTint.footing });
      b.addBox(matPlaster, [-0.22, 1.78, -0.42], [2.36, 1.24, 1.72], undefined, { castShadow: true, receiveShadow: true });
      b.addBox(matStoneDark, [-0.22, 1.18, -0.42], [2.58, 0.16, 1.93]);
      b.addBox(matStoneDark, [-0.22, 2.38, -0.42], [2.54, 0.14, 1.90]);

      // 석조 아치 입구
      b.addBox(matStoneDark, [-0.22, 0.64, 0.50], [0.96, 1.12, 0.16]);
      b.addBox(matWood, [-0.22, 0.58, 0.56], [0.98, 0.72, 0.13], [0, 0, Math.PI / 2]);
      addFramedWindow(ctx, b, -0.96, 0.70, 0.48, 0, 0.58, false);
      addFramedWindow(ctx, b, 0.52, 0.70, 0.48, 0, 0.58, false);
      addFramedWindow(ctx, b, -0.88, 1.80, 0.46, 0, 0.66, true);
      addFramedWindow(ctx, b, -0.22, 1.80, 0.46, 0, 0.66, true);
      addFramedWindow(ctx, b, 0.44, 1.80, 0.46, 0, 0.66, true);

      addHouseRoof(ctx, b, matPlaster, { x: -0.22, y: 2.40, z: -0.42, width: 2.36, depth: 1.72, rise: 1.70, eave: 0.22, color: districtRoofHex });

      // 우측 미니 시계탑
      b.addBox(matStone, [1.20, 1.72, -0.48], [0.88, 3.35, 0.88], undefined, { castShadow: true, receiveShadow: true, color: houseTint.tower });
      b.addBox(matStoneDark, [1.20, 3.38, -0.48], [1.04, 0.19, 1.04]);
      b.addCone(matRoofBase, [1.20, 4.18, -0.48], [1.40, 1.48, 1.40], [0, Math.PI * 0.25, 0], { color: districtRoofHex, castShadow: true });
      b.addSphere(matBrass, [1.20, 4.95, -0.48], [0.17, 0.22, 0.17]);
      // 시계판 (발광)
      b.addCylinder(matLanternGlass, [1.20, 2.86, -0.02], [0.54, 0.06, 0.54], [Math.PI * 0.5, 0, 0]);
      b.addTorus(matBrass, [1.20, 2.86, -0.01], [0.60, 0.50, 0.60], [Math.PI * 0.5, 0, 0]);

      // 전면 광장 원형 석조 분수
      b.addCylinder(matStoneDark, [-0.15, 0.18, 1.26], [1.18, 0.26, 1.18], undefined, { receiveShadow: true });
      b.addTorus(matMarble, [-0.15, 0.32, 1.26], [1.12, 1.12, 1.12]);
      b.addCylinder(matWaterTile, [-0.15, 0.28, 1.26], [0.98, 0.08, 0.98]);
      b.addCylinder(matMarble, [-0.15, 0.52, 1.26], [0.22, 0.52, 0.22], undefined, { tapered: true });
      b.addCylinder(matWaterTile, [-0.15, 0.82, 1.26], [0.34, 0.08, 0.34]);
      fountainSpill(ctx, b, -0.15, 1.26, true);

      // 좌우 미니 가로수 (마을 실효 테마 색조 통일 — autumn 단풍 · snow 설원 · citadel 침엽 · sakura 벚꽃 · meadow 초원)
      const miniTreePair: readonly [number, number, number][] =
        villageTheme === "autumn"
          ? [[-1.56, 1.25, 0xd94832], [1.54, 1.22, 0xf5ba32]]
          : villageTheme === "snow"
            ? [[-1.56, 1.25, 0x6ea8b0], [1.54, 1.22, 0x93c5fd]]
            : villageTheme === "citadel"
              ? [[-1.56, 1.25, 0x366d52], [1.54, 1.22, 0x4c8a72]]
              : villageTheme === "sakura"
                ? [[-1.56, 1.25, 0xfba9cd], [1.54, 1.22, 0xffcce2]]
                : [[-1.56, 1.25, 0x5cc458], [1.54, 1.22, 0x79d464]];
      for (const [tx, tz, leafHex] of miniTreePair) {
        b.addBox(matStoneDark, [tx, 0.14, tz], [0.56, 0.20, 0.56]);
        b.addCylinder(matBark, [tx, 0.62, tz], [0.16, 0.92, 0.16], undefined, { tapered: true });
        b.addDodeca(matFoliageBase, [tx, 1.32, tz], [0.96, 0.82, 0.96], undefined, { color: leafHex, castShadow: true });
      }
      return;
    }

    // Tier 5 (메트로폴리스 성채): 다층 길드홀 성채 + 중앙 첨탑 + 코너 뾰족탑 + 성벽 아치 + 빛나는 크리스탈 등대
    // 2단 대리석/석조 기단 테라스
    b.addBox(matStoneDark, [0, 0.08, 0.08], [4.15, 0.16, 3.95], undefined, { receiveShadow: true });
    b.addBox(matMarble, [0, 0.20, 0.04], [3.62, 0.14, 3.42], undefined, { receiveShadow: true });

    // 본성 홀
    b.addBox(matStone, [0, 1.02, -0.25], [2.62, 1.56, 2.08], undefined, { castShadow: true, receiveShadow: true, color: houseTint.footing });
    b.addBox(matMarble, [0, 1.82, -0.25], [2.84, 0.18, 2.28]);
    b.addBox(matPlaster, [0, 2.38, -0.25], [2.12, 1.02, 1.66], undefined, { castShadow: true, receiveShadow: true });
    addHouseRoof(ctx, b, matMarble, { y: 2.89, z: -0.25, width: 2.12, depth: 1.66, rise: 1.03, eave: 0.23, color: districtRoofHex });

    // 중앙 다층 첨탑 (크리스탈 등대 받침)
    b.addCylinder(matMarble, [0, 3.45, -0.25], [1.12, 2.35, 1.12], undefined, { tapered: true, castShadow: true, receiveShadow: true });
    b.addCylinder(matStoneDark, [0, 4.58, -0.25], [1.32, 0.17, 1.32]);
    // 등대 받침 기둥 4개
    for (let k = 0; k < 4; k += 1) {
      const a = (k / 4) * Math.PI * 2 + Math.PI * 0.25;
      b.addCylinder(matBrass, [Math.cos(a) * 0.42, 4.92, -0.25 + Math.sin(a) * 0.42], [0.09, 0.62, 0.09]);
    }

    // 코너 뾰족탑 4기
    for (const tx of [-1.36, 1.36]) {
      for (const tz of [-1.26, 0.76]) {
        b.addCylinder(matStone, [tx, 1.48, tz], [0.70, 2.62, 0.70], undefined, { castShadow: true, receiveShadow: true, color: houseTint.tower });
        b.addCylinder(matMarble, [tx, 2.82, tz], [0.84, 0.16, 0.84]);
        b.addCone(matRoofBase, [tx, 3.54, tz], [1.00, 1.36, 1.00], undefined, { color: districtRoofHex, castShadow: true });
        b.addSphere(matBrass, [tx, 4.23, tz], [0.15, 0.21, 0.15]);
      }
    }

    // 야경 발광 창문 행렬
    for (const wx of [-0.68, 0, 0.68]) {
      addFramedWindow(ctx, b, wx, 1.12, 0.80, 0, 0.56, false);
      addFramedWindow(ctx, b, wx, 2.36, 0.59, 0, 0.52, false);
    }

    // 전면 성벽 아치 게이트
    for (const gx of [-0.74, 0.74]) {
      b.addBox(matStone, [gx, 0.86, 1.48], [0.46, 1.38, 0.46], undefined, { castShadow: true });
      b.addBox(matMarble, [gx, 1.60, 1.48], [0.56, 0.12, 0.56]);
      b.addCylinder(matLanternGlass, [gx, 1.78, 1.48], [0.18, 0.24, 0.18]);
    }
    b.addBox(matStoneDark, [0, 1.42, 1.48], [1.56, 0.28, 0.42], undefined, { castShadow: true });
    b.addBox(matRoofBase, [0, 1.66, 1.48], [1.90, 0.16, 0.64], undefined, { color: districtRoofHex });
  });

  // 프레임 바깥 월드 좌표 기반 동적 소품 등록 (깃발 · 불꽃 · 가로등 · 크리스탈 등대 · Tier 0 청사진)
  const cosY = Math.cos(d.rotationY);
  const sinY = Math.sin(d.rotationY);
  const toWorld = (lx: number, ly: number, lz: number) => ({
    x: d.x + (lx * cosY + lz * sinY) * fitScale,
    y: gy + ly * fitScale,
    z: d.z + (-lx * sinY + lz * cosY) * fitScale,
  });

  // 폴백은 본관 용마루와 앞쪽 두 망루에 깃대를 고정하고, 상태 깃발도 같은 좌표를 쓴다.
  const ridgeX = hasCustomDistrict ? 0 : -0.22;
  const isClassicCitadel = !hasCustomDistrict || districtSlot === "district-tier5";
  const spX = !hasCustomDistrict ? 1.36 : isClassicCitadel ? 1.12 : 1.18;
  const spBaseY = isClassicCitadel ? 4.18 : 3.32;
  const spZ = !hasCustomDistrict ? 0.76 : isClassicCitadel ? 0.90 : 0.96;
  const spH = isClassicCitadel ? 0.96 : 1.18;

  if (d.tier === 0 && !hasCustomDistrict) {
    const fPos = toWorld(0.58, 1.68, -0.42);
    registerBanner(ctx, fPos.x, fPos.y, fPos.z, d.rotationY + 0.2, toneHex, 0.58 * fitScale, 0.30 * fitScale);
    // 이젤 정면에 청사진 캔버스 텍스처 부착
    const bpPos = toWorld(-0.48, 0.96, -0.055);
    mountTexturedPlaque(
      ctx,
        parent,
      matBlueprintEasel,
      bpPos.x,
      bpPos.y,
      bpPos.z,
      0.78 * fitScale,
      0.56 * fitScale,
      d.rotationY,
      -0.18,
    );
  } else if (d.tier === 1) {
    if (!hasCustomDistrict || districtSlot === "district-tier1") {
      // world-asset-registry.ts에서 보정된 EmberCore 중심 (0.88+0.38, 0.22, 0.82+0.26) × (2.15 / 2.785) ≈ (0.97, 0.17, 0.83)
      const fl = hasCustomDistrict ? toWorld(0.97, 0.17, 0.83) : toWorld(1.08, 0.12, 0.88);
      registerFlame(ctx, fl.x, fl.y, fl.z, (hasCustomDistrict ? 0.56 : 0.60) * fitScale);
    }
    // 바닥판 경계 완화용 저채도 자연 자갈/눈 가장자리 완충 돌
    const skirtMat = villageTheme === "snow" ? matSnowCap : matStoneDark;
    const skirtR = districtSlot === "district-tier1-c" ? 1.88 : 1.54;
    for (let si = 0; si < 10; si += 1) {
      const ang = (si / 10) * Math.PI * 2 + 0.35;
      const sp = toWorld(Math.cos(ang) * skirtR, 0.028, Math.sin(ang) * skirtR);
      b.addDodeca(
        skirtMat,
        [sp.x, sp.y, sp.z],
        [0.40 * fitScale, 0.065, 0.32 * fitScale],
        [0, ang, 0],
        { flat: true, receiveShadow: true },
      );
    }
    // Tier 1 캠프·마차 디테일 보강: 천 주름·따뜻한 걸이 랜턴·목재 보급 소품 (추가 draw call 0)
    const isWagonVariant = districtSlot === "district-tier1-b" || districtSlot === "district-tier1-c";
    const mutedAccentCol = new Color(toneHex).lerp(new Color(0xe1af81), 0.22).getHex();
    const propOriginX = isWagonVariant ? -1.56 : -1.32;
    const propOriginZ = isWagonVariant ? 0.92 : 0.78;
    // 천 주름이 잡힌 측면 린넨 차양 + 말아 둔 천 묶음
    const drapeP = toWorld(propOriginX, 0, propOriginZ);
    b.withFrame(drapeP.x, getTerrainBaseHeight(ctx, drapeP.x, drapeP.z), drapeP.z, d.rotationY + 0.18, fitScale, () => {
      b.addCylinder(matTimber, [-0.42, 0.58, 0.0], [0.08, 1.16, 0.08], undefined, { castShadow: true });
      b.addCylinder(matTimber, [0.42, 0.58, 0.0], [0.08, 1.16, 0.08], undefined, { castShadow: true });
      b.addCylinder(matTimber, [0.0, 1.12, 0.0], [0.08, 1.10, 0.08], [0, 0, Math.PI * 0.5]);
      // 3겹 물결 주름 천막 차양을 횡목 위에 걸쳐 양옆으로 늘어뜨린다.
      for (let fi = -1; fi <= 1; fi += 1) {
        b.addBox(
          fi === 0 ? matRoofBase : matCanvas,
          [fi * 0.33, fi === 0 ? 1.08 : 1.055, 0.18],
          [0.35, 0.05, 0.77],
          [0.40, 0, -fi * 0.16],
          { color: fi === 0 ? mutedAccentCol : 0xffebc9, castShadow: true, receiveShadow: true },
        );
      }
      // 두 꾸러미의 축을 분리하고 각 끈을 해당 축과 직각으로 감는다.
      b.addBox(matWood, [0.0, 0.08, 0.12], [0.78, 0.10, 0.46], undefined, { castShadow: true, receiveShadow: true });
      b.addCylinder(matRoofBase, [-0.086, 0.21, 0.024], [0.16, 0.56, 0.16], [0, 0, Math.PI / 2], { color: 0xffebc9, castShadow: true });
      b.addCylinder(matRoofBase, [0.124, 0.20, 0.198], [0.14, 0.48, 0.14], [0, 0, Math.PI / 2], { color: mutedAccentCol, castShadow: true });
      b.addCylinder(matBellRope, [-0.16, 0.21, 0.024], [0.176, 0.034, 0.176], [0, 0, Math.PI / 2]);
      b.addCylinder(matBellRope, [0.18, 0.20, 0.198], [0.154, 0.034, 0.154], [0, 0, Math.PI / 2]);
    });
    addContactShadow(ctx, b, drapeP.x, drapeP.z, 0.72 * fitScale, 0.56 * fitScale, d.rotationY + 0.18);

    // 따뜻한 캠프 목재 걸이 랜턴 기둥 (노을·밤 은은한 호박빛 점등 연동)
    const lanP = toWorld(isWagonVariant ? 1.58 : 1.38, 0, isWagonVariant ? 0.96 : -0.35);
    const lanGy = getTerrainBaseHeight(ctx, lanP.x, lanP.z);
    if (lanGy >= 0.05) {
      b.withFrame(lanP.x, lanGy, lanP.z, d.rotationY - 0.35, fitScale, () => {
        b.addCylinder(matStoneDark, [0, 0.09, 0], [0.34, 0.18, 0.34], undefined, { tapered: true, receiveShadow: true });
        b.addCylinder(matTimber, [0, 0.86, 0], [0.09, 1.54, 0.09], undefined, { tapered: true, castShadow: true });
        b.addBox(matTimber, [0, 1.56, 0.18], [0.07, 0.07, 0.46], [-0.10, 0, 0]);
        b.addCylinder(matIron, [0, 1.44, 0.34], [0.025, 0.14, 0.025]);
        b.addCone(matIron, [0, 1.35, 0.34], [0.24, 0.10, 0.24]);
        b.addCylinder(matLanternGlass, [0, 1.24, 0.34], [0.16, 0.18, 0.16]);
        b.addCylinder(matBrass, [0, 1.13, 0.34], [0.14, 0.04, 0.14]);
      });
      addContactShadow(ctx, b, lanP.x, lanP.z, 0.42 * fitScale, 0.42 * fitScale);
      streetlampAnchors.push(new Vector3(lanP.x, lanGy + 0.18, lanP.z));
      lampGroundAnchors.push(new Vector3(lanP.x, lanGy, lanP.z));
    }

    // 철테 오크통과 보급 상자·자루
    const crateP = toWorld(isWagonVariant ? 1.46 : -1.34, 0, isWagonVariant ? -0.82 : -0.82);
    const crateGy = getTerrainBaseHeight(ctx, crateP.x, crateP.z);
    if (crateGy >= 0.05) {
      queueInstancedSlot(ctx, "village-yard", {
        x: crateP.x, y: crateGy, z: crateP.z, rotationY: d.rotationY + 0.42, scale: 0.88 * fitScale,
      });
      addContactShadow(ctx, b, crateP.x, crateP.z, 0.68 * fitScale, 0.56 * fitScale, d.rotationY + 0.42);
    }
  } else if (d.tier === 3 && !hasCustomDistrict) {
    const lp = toWorld(1.38, 0, 1.18);
    addHangingStreetlamp(ctx, b, lp.x, lp.z, d.rotationY - 0.6, false);
  } else if (d.tier === 4) {
    // Tier 4 상급 건물 첨탑 배너 (기존 InstancedBucket + bannerInstanced 풀 재사용, 추가 draw call 0)
    const spireP = toWorld(ridgeX, 4.10, 0.08);
    b.withFrame(spireP.x, spireP.y, spireP.z, d.rotationY, fitScale, () => {
      b.addCylinder(matBrass, [0, 0.44, 0], [0.042, 0.88, 0.042], undefined, { tapered: true });
      b.addOctahedron(matBrass, [0, 0.90, 0], [0.10, 0.146, 0.10]);
    });
    const banP = toWorld(ridgeX, 4.86, 0.08);
    registerBanner(ctx, banP.x, banP.y, banP.z, d.rotationY + 0.25, toneHex, 0.64 * fitScale, 0.28 * fitScale);
  } else if (d.tier === 5) {
    // district-tier5.glb 중앙 등대 기단 상단(5.60m, z=-0.18) 위로 부유 크리스탈 배치
    const cp = hasCustomDistrict ? toWorld(0, 6.08, -0.18) : toWorld(0, 5.45, -0.25);
    registerCrystal(ctx, cp.x, cp.y, cp.z, 0.72 * fitScale, crystalHex);
    // 성채 중앙 등대는 야간 PointLight 앵커로도 활용
    streetlampAnchors.push(new Vector3(cp.x, gy + 2.8, cp.z));
    // Tier 5 성채 좌우 전면 첨탑/난간 황금 피니얼 + 깃발 배너 (바리에이션별 지붕 높이에 밀착 배치, 추가 draw call 0)
    for (const side of [-1, 1] as const) {
      const spBase = toWorld(side * spX, spBaseY, spZ);
      b.withFrame(spBase.x, spBase.y, spBase.z, d.rotationY, fitScale, () => {
        b.addCylinder(matBrass, [0, spH * 0.5, 0], [0.045, spH, 0.045], undefined, { tapered: true });
        b.addOctahedron(matBrass, [0, spH + 0.02, 0], [0.11, 0.153, 0.11]);
      });
      const spBan = toWorld(side * spX, spBaseY + spH - 0.14, spZ);
      registerBanner(
        ctx,
          spBan.x,
        spBan.y,
        spBan.z,
        d.rotationY + side * 0.22,
        side < 0 ? toneHex : 0xeab308,
        0.66 * fitScale,
        0.28 * fitScale,
      );
    }
  }

  // 공유 구역(2명 이상 사령관 공동 소유): 정면 우측 마당에 공동 소속 색 합동 깃발 배치 (추가 draw call 0)
  let recordedGitAnchor = false;
  if (d.sharedCoOwnerTones && d.sharedCoOwnerTones.length >= 2) {
    const jointLocalX = d.tier === 1 ? 1.56 : 1.74;
    const jointLocalZ = d.tier === 1 ? 1.58 : 1.68;
    const jfP = toWorld(jointLocalX, 0, jointLocalZ);
    const jfGy = getTerrainBaseHeight(ctx, jfP.x, jfP.z);
    if (jfGy >= 0.05) {
      const flagCount = Math.min(3, d.sharedCoOwnerTones.length);
      const poleH = 2.68;
      b.withFrame(jfP.x, jfGy, jfP.z, d.rotationY, fitScale, () => {
        b.addCylinder(matStoneDark, [0, 0.10, 0], [0.36, 0.20, 0.36], undefined, { tapered: true, receiveShadow: true });
        b.addCylinder(matBrass, [0, 0.23, 0], [0.22, 0.07, 0.22]);
        b.addCylinder(matIron, [0, poleH * 0.5 + 0.12, 0], [0.052, poleH, 0.052], undefined, { tapered: true, castShadow: true });
        b.addCylinder(matBrass, [0, poleH + 0.067, 0], [0.095, 0.082, 0.095]);
        b.addOctahedron(matBrass, [0, poleH + 0.16, 0], [0.11, 0.15, 0.11]);
        for (let fi = 0; fi < flagCount; fi += 1) {
          const bandY = poleH - 0.18 - fi * 0.31;
          b.addCylinder(matBrass, [0, bandY + 0.11, 0], [0.075, 0.035, 0.075]);
        }
      });
      addContactShadow(ctx, b, jfP.x, jfP.z, 0.38 * fitScale, 0.38 * fitScale);
      for (let fi = 0; fi < flagCount; fi += 1) {
        const coTone = d.sharedCoOwnerTones[fi]!;
        const coHex = TONE_ROOF_HEX[coTone];
        const bandY = jfGy + (poleH - 0.18 - fi * 0.31) * fitScale;
        registerBanner(
          ctx,
            jfP.x,
          bandY,
          jfP.z,
          d.rotationY + 0.34 + fi * 0.06,
          coHex,
          0.70 * fitScale,
          0.24 * fitScale,
        );
      }
      districtGitFlagAnchors.set(d.id, {
        x: jfP.x,
        z: jfP.z,
        groundY: jfGy,
        poleHeight: poleH * fitScale,
        flagY: jfGy + (poleH - 0.18 - flagCount * 0.30) * fitScale,
        baseRotY: d.rotationY + 0.38,
        fitScale,
        hasExistingPole: true,
      });
      recordedGitAnchor = true;
    }
  }

  if (!recordedGitAnchor) {
    if (d.tier === 4) {
      const banP = toWorld(ridgeX, 4.86, 0.08);
      districtGitFlagAnchors.set(d.id, {
        x: banP.x,
        z: banP.z,
        groundY: gy,
        poleHeight: 0.88 * fitScale,
        flagY: banP.y - 0.30 * fitScale,
        baseRotY: d.rotationY + 0.25,
        fitScale,
        hasExistingPole: true,
      });
    } else if (d.tier === 5) {
      const spBan = toWorld(spX, spBaseY + spH - 0.44, spZ);
      districtGitFlagAnchors.set(d.id, {
        x: spBan.x,
        z: spBan.z,
        groundY: gy,
        poleHeight: spH * fitScale,
        flagY: spBan.y,
        baseRotY: d.rotationY + 0.22,
        fitScale,
        hasExistingPole: true,
      });
    } else {
      // 공유 구역 합동 깃발과 동일한 정면 우측 여유 마당 좌표를 사용해 천막·린넨 거치대·랜턴 소품과 관통을 방지한다.
      const localX = d.tier === 0 ? 1.18 : d.tier === 1 ? 1.56 : d.tier === 2 ? 1.66 : 1.74;
      const localZ = d.tier === 0 ? 1.18 : d.tier === 1 ? 1.58 : d.tier === 2 ? 1.64 : 1.68;
      const poleHBase = d.tier === 0 ? 2.05 : d.tier === 1 ? 2.42 : d.tier === 2 ? 2.78 : 3.15;
      const gp = toWorld(localX, 0, localZ);
      const gpGy = Math.max(0.08, getTerrainBaseHeight(ctx, gp.x, gp.z));
      const poleH = poleHBase * fitScale;
      districtGitFlagAnchors.set(d.id, {
        x: gp.x,
        z: gp.z,
        groundY: gpGy,
        poleHeight: poleH,
        flagY: gpGy + poleH - 0.18 * fitScale,
        baseRotY: d.rotationY + 0.32,
        fitScale,
        hasExistingPole: false,
      });
    }
  }

  // (#3) 고성장(Tier 4~5) 또는 연결 목표 보유 구역: 정면 처마 상단에 황금 기념 문장 링 + 별빛 보석 장식 (추가 draw call 0)
  if (d.tier >= 4 || d.linkedObjectiveIds.length > 0) {
    const crestH = d.tier >= 5 ? 3.95 : d.tier === 4 ? 3.70 : d.tier === 3 ? 2.65 : 1.95;
    const crestZ = d.tier >= 4 ? 1.88 : 1.55;
    const crestX = districtSlot === "district-tier3-c" ? -0.68 : 0;
    const crestP = toWorld(crestX, crestH, crestZ);
    b.addTorus(matBrass, [crestP.x, crestP.y, crestP.z], [0.34 * fitScale, 0.34 * fitScale, 0.34 * fitScale], [Math.PI * 0.5, d.rotationY, 0]);
    b.addOctahedron(matAccentBase, [crestP.x, crestP.y, crestP.z], [0.20 * fitScale, 0.24 * fitScale, 0.14 * fitScale], [0, d.rotationY, 0], {
      color: d.tier >= 5 ? 0xfbbf24 : toneHex,
    });
  }

  // Tier 0~5 전 구역 안정적 3D 레이캐스트 히트 프록시 (GLB·폴백 모두 일관 피킹, 0 렌더 비용)
  const hitHeight =
    d.tier === 0 ? 1.95
      : d.tier === 1 ? 2.45
        : d.tier === 2 ? 3.40
          : d.tier === 3 ? 4.45
            : d.tier === 4 ? 6.05
              : 6.55;
  const hitRadius = Math.max(1.85, d.radius * 0.98);
  const hitMesh = new Mesh(districtHitGeo, matInvisibleHit);
  hitMesh.name = `district-hit:${d.theaterId}`;
  hitMesh.position.set(d.x, gy, d.z);
  hitMesh.scale.set(hitRadius, hitHeight * fitScale, hitRadius);
  hitMesh.userData = districtMeta;
  districtHitGroup.add(hitMesh);
  ctx.architecture.districtHitTargets.push(hitMesh);

  const padHalf = (d.tier >= 5 ? 2.38 : d.tier >= 4 ? 2.24 : d.tier >= 3 ? 2.08 : 1.92) * fitScale;
  addContactShadow(ctx, b, d.x, d.z, d.radius * 0.92, d.radius * 0.92);
  // Tier 1~5 마을 주택·소규모 캠프 정면 창빛·등불의 바닥 온기 번짐 (동적 PointLight 추가 없이 nightFactor 연동)
  if (d.tier >= 1 && d.tier <= 5) {
    const spillLocalZ = d.tier >= 5 ? 3.15 : d.tier === 4 ? 2.95 : d.tier === 3 ? 2.68 : d.tier === 2 ? 2.32 : 1.62;
    const spillW = (d.tier >= 5 ? 5.15 : d.tier === 4 ? 4.75 : d.tier === 3 ? 4.10 : d.tier === 2 ? 3.95 : 3.15) * fitScale;
    const spillD = (d.tier >= 5 ? 3.45 : d.tier === 4 ? 3.25 : d.tier === 3 ? 2.85 : d.tier === 2 ? 2.95 : 2.55) * fitScale;
    const winSpillPos = toWorld(0, 0, spillLocalZ);
    const winSpillY = Math.max(gy, getTerrainBaseHeight(ctx, winSpillPos.x, winSpillPos.z));
    windowGroundAnchors.push({
      x: winSpillPos.x,
      y: winSpillY,
      z: winSpillPos.z,
      yaw: d.rotationY,
      width: spillW,
      depth: spillD,
    });
  }
  addGrassClearZone(ctx, d.x, d.z, Math.max(d.radius * 0.98, padHalf + 0.35));
  addGrassClearBox(ctx, d.x, d.z, padHalf + 0.45, padHalf + 0.45, d.rotationY);
  if (d.tier >= 1) {
    ctx.spatial.colliders.push({ x: d.x, z: d.z, r: d.radius * 0.42 });
    const occBuildingR = Math.max(
      d.radius * 0.84,
      d.tier >= 4 ? 2.65 : d.tier === 3 ? 2.35 : d.tier === 2 ? 2.05 : 1.55,
    );
    const occBuildingH = Math.max(
      districtRoofHeight(d.tier) + 1.15,
      d.tier >= 4 ? 6.2 : d.tier === 3 ? 5.1 : d.tier === 2 ? 3.9 : 2.6,
    );
    addCameraOccluder(ctx, d.x, d.z, occBuildingR, occBuildingH, 0, "building");
  } else if (d.tier === 0) {
    // Tier 0 청사진 이젤(절차·GLB 공통 로컬 약 (-0.47, -0.19), 높이 ~1.4m)은 사령관 얼굴 높이를 가릴 수 있는 낮은 소품이다.
    // `foliage` 종류로 등록해 일반 추적 카메라 스프링암·프록시 메시는 무시하고, 대화·드레스업 포커스 구도 검사(includeFoliage)에서만
    // 사령관 얼굴 앞을 가로막는 카메라 후보를 걸러낸다.
    const cosR = Math.cos(d.rotationY);
    const sinR = Math.sin(d.rotationY);
    const easelLocalX = -0.47;
    const easelLocalZ = -0.19;
    addCameraOccluder(
      ctx,
        d.x + (easelLocalX * cosR + easelLocalZ * sinR) * fitScale,
      d.z + (-easelLocalX * sinR + easelLocalZ * cosR) * fitScale,
      0.5 * fitScale,
      1.4 * fitScale,
      0,
      "foliage",
    );
  }
}

/** 마을 바닥판 한 장. 이 값들이 같으면 재건해도 그대로 다시 쓴다. */
interface Courtyard {
  readonly key: string;
  readonly geometry: BufferGeometry;
}

function courtyardGeometry(ctx: SceneContext, v: WorldVillageSpec, theme: EffectiveVillageTheme): BufferGeometry {
  const { courtyards } = ctx.architecture;
  // 바닥판은 정사각이라 모서리까지 닿는 테라스를 모두 본다.
  const reach = (v.radius + 1.8) * Math.SQRT2;
  const terraces = [...ctx.terrain.terrainZoneCache, ...ctx.terrain.terrainVillageCache]
    .filter((t) => Math.hypot(t.x - v.x, t.z - v.z) < t.outerR + reach)
    .map((t) => `${t.x},${t.z},${t.innerR},${t.outerR},${t.targetH}`);
  const key = [v.x, v.z, v.radius, v.gateAngle, v.overallTier, theme, ...terraces, ...v.districts.map((d) => `${d.x},${d.z},${d.radius}`)].join("|");
  const known = courtyards.get(v.id);
  if (known?.key === key) return known.geometry;
  known?.geometry.dispose();
  const geometry = markSharedGeometry(createCourtyardGeometry(ctx, v, theme));
  courtyards.set(v.id, { key, geometry });
  return geometry;
}

/** 사라진 마을의 바닥판을 놓아준다. `villages`를 비워 부르면 모두 놓아준다. */
export function pruneCourtyards(ctx: SceneContext, villages: readonly WorldVillageSpec[]): void {
  const { courtyards } = ctx.architecture;
  const alive = new Set(villages.map((v) => v.id));
  for (const [id, { geometry }] of [...courtyards]) {
    if (alive.has(id)) continue;
    geometry.dispose();
    courtyards.delete(id);
  }
}

function createCourtyardGeometry(ctx: SceneContext, v: WorldVillageSpec, theme: EffectiveVillageTheme): BufferGeometry {
  const isCitadelBiome = theme === "citadel";
  const isSakuraBiome = theme === "sakura";
  const isAutumnBiome = theme === "autumn";
  const isSnowTheme = theme === "snow";
  const useFlagstoneGround = v.overallTier >= 3 || isCitadelBiome;
  const isHighTierStonePlaza = v.overallTier >= 4;
  const courtyardSpan = (v.radius + (useFlagstoneGround ? 1.8 : 1.1)) * 2;
  const courtyardSeg = 40;
  const courtyardGeo = new PlaneGeometry(courtyardSpan, courtyardSpan, courtyardSeg, courtyardSeg);
  courtyardGeo.rotateX(-Math.PI * 0.5);
  const cPos = courtyardGeo.attributes["position"] as BufferAttribute;
  const cUv = courtyardGeo.attributes["uv"] as BufferAttribute;
  const cRgba = new Float32Array(cPos.count * 4);
  const themeTintR =
    isSnowTheme ? 0.94 : isCitadelBiome ? 0.93 : isSakuraBiome ? 1.01 : isAutumnBiome ? 1.03 : 1.00;
  const themeTintG =
    isSnowTheme ? 0.98 : isCitadelBiome ? 0.96 : isSakuraBiome ? 0.95 : isAutumnBiome ? 0.96 : 0.99;
  const themeTintB =
    isSnowTheme ? 1.04 : isCitadelBiome ? 1.02 : isSakuraBiome ? 0.95 : isAutumnBiome ? 0.88 : 0.96;
  const uvScale = useFlagstoneGround ? 0.28 : 0.32;
  for (let i = 0; i < cPos.count; i += 1) {
    const lx = cPos.getX(i);
    const lz = cPos.getZ(i);
    const wx = v.x + lx;
    const wz = v.z + lz;
    const wy = getTerrainBaseHeight(ctx, wx, wz) + 0.024;
    cPos.setY(i, wy);
    cUv.setXY(i, lx * uvScale, lz * uvScale);

    const dv = Math.hypot(lx, lz);
    const ang = Math.atan2(lz, lx);
    const edgeWave =
      Math.sin(ang * 5.0 + v.x * 0.7) * 0.58
      + Math.cos(ang * 3.0 - v.z * 0.6) * 0.46
      + Math.sin(ang * 8.0 + v.x * 1.3) * 0.24;
    const path = trodden(v, lx, lz);
    let edgeAlpha: number;
    if (useFlagstoneGround) {
      let dGate = Math.abs(ang - v.gateAngle);
      if (dGate > Math.PI) dGate = Math.PI * 2 - dGate;
      const gateApronW = 1 - smoothstep(0.32, 0.62, dGate);
      const subtleWave = edgeWave * 0.14;
      const innerR = v.radius - 0.35 + gateApronW * 0.45 + subtleWave * 0.5;
      const outerR = v.radius + 0.65 + gateApronW * 0.95 + subtleWave;
      edgeAlpha = 1 - smoothstep(innerR, outerR, dv);
    } else {
      const innerR = Math.max(2.2, v.radius - 2.55 + edgeWave);
      const outerR = v.radius + 0.05 + edgeWave;
      // 낮은 등급 마을은 다닌 자리만 자갈이 드러나고 나머지는 풀밭으로 남는다.
      edgeAlpha = (1 - smoothstep(innerR, outerR, dv)) * path;
    }
    const brookMask = isInBrookChannel(wx, wz, 0.4) ? 0 : 1;
    const peakAlpha = isHighTierStonePlaza ? 0.96 : useFlagstoneGround ? 0.94 : 0.86;
    const subtleVar = 0.94 + ((Math.sin(wx * 0.55 + wz * 0.42) * 0.5 + 0.5) * 0.10);

    // 포장 마당은 발길이 뜸한 담 밑으로 갈수록 이끼 색이 돈다.
    const moss = useFlagstoneGround ? (1 - path) * (0.35 + 0.65 * smoothstep(v.radius * 0.4, v.radius * 0.95, dv)) : 0;
    cRgba[i * 4 + 0] = Math.min(1, themeTintR * subtleVar) * (1 - moss * 0.24);
    cRgba[i * 4 + 1] = Math.min(1, themeTintG * subtleVar) * (1 - moss * 0.13);
    cRgba[i * 4 + 2] = Math.min(1, themeTintB * subtleVar) * (1 - moss * 0.30);
    cRgba[i * 4 + 3] = edgeAlpha * peakAlpha * brookMask;
  }
  courtyardGeo.setAttribute("color", new BufferAttribute(cRgba, 4));
  cPos.needsUpdate = true;
  cUv.needsUpdate = true;
  courtyardGeo.computeVertexNormals();
  return courtyardGeo;
}

/** 사령관별 마을(Village) — 경계 울타리/석조 담장 · Blender 정문 아치/푯말/배너 · 자갈길 · 바이옴(meadow/sakura/autumn/citadel/snow) · 내부 Theater 구역 */
export function buildVillage(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group, v: WorldVillageSpec): void {
  const { assetRegistry } = ctx.core;
  const {
    matAccentBase, matBark, matBrass, matCanvas, matFoliageBase, matIron, matLanternGlass, matMarble,
    matPlasterWarm, matRoofBase, matSnowCap, matStone, matStoneDark, matTimber, matVillageFlagstone,
    matVillageGravel, matWaterTile, matWood, matWoodLight,
  } = ctx.materials;
  const {
    fallbackStoneGatePlaqueGeo, fountainGeo, stoneGateBannerGeo, stoneGatePlaqueGeo, woodGateBannerGeo,
    woodGatePlaqueGeo,
  } = ctx.signage;
  const { streetlampAnchors, windowGroundAnchors } = ctx.architecture;
  const { customizerClearableObjects } = ctx.customizer;
  const gy = getTerrainBaseHeight(ctx, v.x, v.z);
  if (gy < 0.05) return;

  const theme = resolveEffectiveVillageTheme(v);
  const isCitadelBiome = theme === "citadel";
  const isSakuraBiome = theme === "sakura";
  const isAutumnBiome = theme === "autumn";
  const isSnowTheme = theme === "snow";
  const toneHex = TONE_ROOF_HEX[v.tone];
  const gateCos = Math.cos(v.gateAngle);
  const gateSin = Math.sin(v.gateAngle);
  const gateFaceYaw = Math.atan2(gateCos, gateSin);

  // 0. 마을 지면 실제 판석·자갈 텍스처 코트야드(지형 곡면 밀착 + 유기적 알파 경계로 초원과 자연스럽게 블렌딩, 평면 단색 원판 탈피)
  // 석재 포장이 깔리는 마을(Tier 3 이상·citadel 바이옴)은 성벽 안쪽까지 깔끔한 석재 포장을 유지하고, 바깥 길·잔디와 만나는 외곽·정문 경계만 부드럽게 마감한다.
  const useFlagstoneGround = v.overallTier >= 3 || isCitadelBiome;
  const courtyardGeo = courtyardGeometry(ctx, v, theme);
  const courtyardMesh = new Mesh(courtyardGeo, useFlagstoneGround ? matVillageFlagstone : matVillageGravel);
  courtyardMesh.position.set(v.x, 0, v.z);
  courtyardMesh.receiveShadow = true;
  courtyardMesh.renderOrder = 0;
  parent.add(courtyardMesh);

  // 1. 마을 중앙 석조 메달리온. 상감 고리와 별 네 갈래가 사령관 색을 받는다.
  addContactShadow(ctx, b, v.x, v.z, 1.62);
  queueInstancedSlot(ctx, "village-medallion", {
    x: v.x,
    y: gy,
    z: v.z,
    rotationY: gateFaceYaw,
    wallTintHex: new Color(toneHex).lerp(new Color(0xd8d0c2), 0.22).getHex(),
  });

  // 1b. 제독 커스텀 마을 중앙 랜드마크 (#4: 분수대 / 벚꽃 정자 / 별빛 시계탑 / 모닥불 쉼터 / 황금 트로피)
  const chosenLandmark = v.landmark ?? "default";
  if (chosenLandmark !== "default") {
    // 정문-중앙 사령관 스폰(v.x + gateCos*1.15) 뒤쪽 중심부(v.x - gateCos*0.35)에 시야·동선 비간섭으로 배치
    const lmx = v.x - gateCos * 0.35;
    const lmz = v.z - gateSin * 0.35;
    const lmy = getTerrainBaseHeight(ctx, lmx, lmz);
    if (lmy >= 0.05) {
      if (chosenLandmark === "fountain") {
        // 사발의 안쪽을 비워 기존 수면을 가리지 않고, 꼭대기 노즐 하단은 받침에 끼운다.
        const masonry = new Mesh(fountainGeo, matMarble);
        masonry.position.set(lmx, lmy, lmz);
        masonry.rotation.y = gateFaceYaw;
        masonry.castShadow = true;
        masonry.receiveShadow = true;
        parent.add(masonry);
        b.withFrame(lmx, lmy, lmz, gateFaceYaw, 1.0, () => {
          b.addCylinder(matWaterTile, [0, 0.28, 0], [1.72, 0.10, 1.72]);
          b.addCylinder(matWaterTile, [0, 1.25, 0], [0.84, 0.05, 0.84]);
          fountainSpill(ctx, b, 0, 0, false);
          b.addCylinder(matBrass, [0, 1.30, 0], [0.28, 0.14, 0.28], undefined, { tapered: true });
          b.addCylinder(matBrass, [0, 1.54, 0], [0.16, 0.42, 0.16], undefined, { tapered: true });
          b.addOctahedron(matAccentBase, [0, 1.82, 0], [0.25, 0.283, 0.25], undefined, { color: toneHex });
        });
        ctx.spatial.colliders.push({ x: lmx, z: lmz, r: 1.12 });
        addCameraOccluder(ctx, lmx, lmz, 0.95, 1.9, 0, "prop");
      } else if (chosenLandmark === "pavilion" && assetRegistry.hasCustomModel("pavilion")) {
        queueInstancedSlot(ctx, "pavilion", {
          x: lmx,
          y: lmy,
          z: lmz,
          rotationY: gateFaceYaw,
          scale: 0.72,
          roofTintHex: toneHex,
        });
        ctx.spatial.colliders.push({ x: lmx, z: lmz, r: 1.18 });
        addCameraOccluder(ctx, lmx, lmz, 1.1, 3.1, 0, "prop");
      } else if (chosenLandmark === "clocktower") {
        b.withFrame(lmx, lmy, lmz, gateFaceYaw, 1.0, () => {
          b.addBox(matStoneDark, [0, 0.14, 0], [1.26, 0.28, 1.26], undefined, { receiveShadow: true, castShadow: true, color: houseTint.tower });
          b.addBox(matMarble, [0, 0.35, 0], [1.11, 0.16, 1.11], undefined, { color: 0xffdfad });
          b.addBox(matCanvas, [0, 1.27, 0], [0.91, 1.74, 0.91], undefined, { castShadow: true, receiveShadow: true, color: 0xffeac0 });
          for (const h of [0.48, 1.32, 2.16]) {
            b.addBox(matWood, [0, h, 0], [1.06, 0.10, 1.06]);
          }
          // 네 면의 시침·분침과 황동 테두리. 창과 시계판은 같은 야간 조명을 쓴다.
          for (let fi = 0; fi < 4; fi += 1) {
            b.withFrame(0, 0, 0, fi * Math.PI / 2, 1, () => {
              b.addBox(matWood, [0.44, 1.31, 0.44], [0.11, 1.72, 0.11]);
              b.addBox(matWood, [0, 0.89, 0.46], [0.33, 0.54, 0.07]);
              b.addBox(matLanternGlass, [0, 0.89, 0.49], [0.21, 0.43, 0.04]);
              b.addBox(matWood, [0, 0.94, 0.51], [0.24, 0.04, 0.03]);
              b.addCylinder(matBrass, [0, 1.75, 0.47], [0.73, 0.12, 0.73], [Math.PI / 2, 0, 0]);
              b.addCylinder(matLanternGlass, [0, 1.75, 0.52], [0.61, 0.06, 0.61], [Math.PI / 2, 0, 0]);
              b.addBox(matTimber, [-0.07, 1.79, 0.56], [0.048, 0.18, 0.035], [0, 0, Math.PI / 3]);
              b.addBox(matTimber, [0.10, 1.81, 0.56], [0.038, 0.24, 0.035], [0, 0, -Math.PI / 3]);
              b.addSphere(matBrass, [0, 1.75, 0.58], [0.09, 0.09, 0.07], undefined, { low: true });
            });
          }
          b.addCylinder(matWood, [0, 2.24, 0], [1.49, 0.11, 1.49]);
          b.addCylinder(matRoofBase, [0, 2.42, 0], [1.63, 0.31, 1.63], undefined, { color: toneHex, tapered: true, castShadow: true });
          b.addCylinder(matBrass, [0, 2.57, 0], [1.21, 0.06, 1.21]);
          b.addCone(matRoofBase, [0, 3.02, 0], [1.27, 0.91, 1.27], undefined, { color: toneHex, castShadow: true });
          b.addSphere(matBrass, [0, 3.51, 0], [0.23, 0.29, 0.23]);
        });
        streetlampAnchors.push(new Vector3(lmx, lmy + 2.2, lmz));
        ctx.spatial.colliders.push({ x: lmx, z: lmz, r: 0.85 });
        addCameraOccluder(ctx, lmx, lmz, 0.72, 3.5, 0, "building");
      } else if (chosenLandmark === "campfire-lounge") {
        // 화덕은 땅이 아니라 메달리온 돌판 위에 앉는다. 땅 높이에 두면 별 상감이 재 바닥을 뚫고 나온다.
        const hearthY = lmy + 0.11;
        if (assetRegistry.hasCustomModel("campfire")) {
          queueInstancedSlot(ctx, "campfire", { x: lmx, y: hearthY, z: lmz, rotationY: gateFaceYaw, scale: 0.92 });
        } else {
          for (let i = 0; i < 6; i += 1) {
            const a = (i / 6) * Math.PI * 2;
            b.addDodeca(matStone, [lmx + Math.cos(a) * 0.52, lmy + 0.08, lmz + Math.sin(a) * 0.52], [0.28, 0.16, 0.26], undefined, { flat: true });
          }
        }
        registerFlame(ctx, lmx, hearthY + 0.10, lmz, 0.74);
        streetlampAnchors.push(new Vector3(lmx, lmy + 1.0, lmz));
        ctx.spatial.colliders.push({ x: lmx, z: lmz, r: 0.78 });
        // 모닥불 양옆 아늑한 목재 벤치
        addWoodenBench(ctx, b, lmx - gateSin * 1.45, lmz + gateCos * 1.45, gateFaceYaw - Math.PI * 0.5);
      } else if (chosenLandmark === "trophy" && assetRegistry.hasCustomModel("trophy-statue")) {
        queueInstancedSlot(ctx, "trophy-statue", { x: lmx, y: lmy, z: lmz, rotationY: gateFaceYaw, scale: 1.05 });
        ctx.spatial.colliders.push({ x: lmx, z: lmz, r: 0.78 });
        addCameraOccluder(ctx, lmx, lmz, 0.72, 2.55, 0, "prop");
      }
      addContactShadow(ctx, b, lmx, lmz, 1.25, 1.25);
      addGrassClearZone(ctx, lmx, lmz, 1.55);
    }
  }

  // 2. 외곽 경계 아크 (입구 ±0.46 rad 개방)
  const boundaryR = v.radius - 0.15;
  const gapHalf = 0.46;
  const arcSpan = Math.PI * 2 - gapHalf * 2;
  const segCount = Math.max(10, Math.round((boundaryR * arcSpan) / 2.2));
  const isStoneWall = isCitadelBiome || v.overallTier >= 3;
  const isGrandWall = isCitadelBiome || v.overallTier >= 4;
  const masonry = VILLAGE_MASONRY[theme];
  const wallShade = masonry.wall;
  // 돌마다 밝기가 달라 원색 그대로 곱하면 탁해지므로 기둥 색 쪽으로 조금 당긴다.
  const wallTint = new Color(masonry.wall).lerp(new Color(masonry.post), 0.5).getHex();
  // 테마는 담의 재료와 갓, 등급은 장식의 단수로 읽힌다. 3: 맨 담, 4: 갓돌과 황동, 5: 사령관 색 고깔 기둥.
  const wallTier = Math.max(3, v.overallTier);
  const wallH = isCitadelBiome ? 0.86 : isSakuraBiome ? 0.74 : isAutumnBiome ? 0.52 : 0.62;
  const wallW = isCitadelBiome ? 0.34 : 0.28;
  const postH = wallH + 0.40;
  const isCrownPost = (i: number): boolean => wallTier >= 5 && (i % 4 === 0 || i === segCount);

  for (let i = 0; i <= segCount; i += 1) {
    const a0 = v.gateAngle + gapHalf + (i / segCount) * arcSpan;
    const px = v.x + Math.cos(a0) * boundaryR;
    const pz = v.z + Math.sin(a0) * boundaryR;
    const py = getTerrainBaseHeight(ctx, px, pz);
    if (py < 0.05) continue;

    const tangYaw = Math.atan2(-Math.sin(a0), Math.cos(a0));
    if (isStoneWall) {
      if (i % 2 === 0 || i === segCount) {
        const crown = isCrownPost(i);
        const lift = postH / 1.02;
        queueInstancedSlot(ctx, "village-post", { x: px, y: py, z: pz, rotationY: tangYaw, scaleY: lift, wallTintHex: masonry.post });
        if (crown) {
          queueInstancedSlot(ctx, "village-crown", { x: px, y: py + 0.99 * lift, z: pz, rotationY: tangYaw, roofTintHex: toneHex });
        } else if (wallTier >= 4) {
          b.addSphere(matBrass, [px, py + postH + 0.15, pz], [0.2, 0.23, 0.2]);
        }
        addCameraOccluder(ctx, px, pz, 0.46, postH + (crown ? 0.75 : 0.45), 0, "wall");
        ctx.spatial.colliders.push({ x: px, z: pz, r: 0.28 });
      }
    } else {
      // 기둥은 울타리 한 칸 모델이 함께 세우고, 닫는 기둥만 따로 둔다. 2등급부터 기둥 머리를 사령관 색으로 칠한다.
      if (i === segCount) b.addCylinder(matWood, [px, py + 0.36, pz], [0.17, 0.88, 0.17], undefined, { color: masonry.fence });
      if (v.overallTier >= 2 && i % 2 === 0) {
        b.addCylinder(matWoodLight, [px, py + 0.82, pz], [0.21, 0.09, 0.21], undefined, { color: toneHex, tapered: true });
      }
    }

    if (i < segCount) {
      const a1 = v.gateAngle + gapHalf + ((i + 1) / segCount) * arcSpan;
      const nx = v.x + Math.cos(a1) * boundaryR;
      const nz = v.z + Math.sin(a1) * boundaryR;
      const mx = (px + nx) * 0.5;
      const mz = (pz + nz) * 0.5;
      const my = getTerrainBaseHeight(ctx, mx, mz);
      const segLen = Math.hypot(nx - px, nz - pz);
      const segYaw = Math.atan2(nx - px, nz - pz);

      if (isStoneWall) {
        const span = segLen + 0.08;
        if (!isSakuraBiome) {
          // 한 칸 걸러 뒤집어 같은 돌이 나란히 되풀이되지 않게 한다.
          queueInstancedSlot(ctx, "village-wall", {
            x: mx,
            y: my,
            z: mz,
            rotationY: segYaw + (i % 2) * Math.PI,
            scaleX: wallW / 0.28,
            scaleY: wallH / 0.62,
            scaleZ: span / 2.24,
            wallTintHex: wallTint,
          });
        }
        b.withFrame(mx, my, mz, segYaw, 1, () => {
          if (isSakuraBiome) {
            b.addBox(matCanvas, [0, wallH / 2, 0], [wallW - 0.03, wallH, span], undefined, { color: wallShade, castShadow: true, receiveShadow: true });
            b.addBox(matStone, [0, 0.06, 0], [wallW + 0.10, 0.20, span], undefined, { color: 0xd9c3bd, receiveShadow: true });
          }
          if (isSakuraBiome) {
            // 기와 맞배 갓: 두 면이 가운데서 만나고 용마루가 이음새를 덮는다.
            for (const side of [-1, 1]) {
              b.addBox(matRoofBase, [side * 0.13, wallH + 0.06, 0], [0.32, 0.07, span], [0, 0, -side * 0.52], { color: toneHex, castShadow: true, receiveShadow: true });
            }
            b.addBox(matTimber, [0, wallH + 0.15, 0], [0.09, 0.08, span]);
          } else if (isCitadelBiome) {
            for (const side of [-1, 1]) {
              const offset = side * segLen * 0.25;
              b.addBox(matCanvas, [0, wallH + 0.18, offset], [wallW, 0.28, segLen * 0.25], undefined, { color: masonry.post, receiveShadow: true });
              b.addBox(matMarble, [0, wallH + 0.32, offset], [wallW + 0.075, 0.08, segLen * 0.28], undefined, { color: masonry.coping });
            }
          } else if (isAutumnBiome) {
            // 낮은 적갈색 돌담 위에 통나무 가로대를 얹는다.
            b.addCylinder(matWood, [0, wallH + 0.17, 0], [0.13, span, 0.13], [Math.PI / 2, 0, 0], { color: masonry.fence });
          } else if (isSnowTheme) {
            b.addDodeca(matSnowCap, [0, wallH + 0.02, 0], [wallW + 0.24, 0.30, segLen * 1.12], undefined, { flat: true, receiveShadow: true });
          }
        });
        // 초원 담은 두 칸마다 덩굴이 갓을 넘는다.
        if (theme === "meadow" && i % 2 === 1) {
          const lean = (hash2(mx, mz) - 0.5) * segLen * 0.4;
          queueInstancedSlot(ctx, "village-ivy", {
            x: mx + Math.sin(segYaw) * lean,
            y: my + wallH + 0.02,
            z: mz + Math.cos(segYaw) * lean,
            rotationY: segYaw + (i % 4 === 1 ? Math.PI : 0),
          });
        }
        addCameraOccluder(ctx, mx, mz, 0.42, Math.max(1.15, wallH + (isCitadelBiome ? 0.60 : 0.50)), 0, "wall");
        ctx.spatial.colliders.push({ x: mx, z: mz, r: 0.24 });
      } else {
        // 양쪽 기둥 자리의 땅 높이에 맞춰 기울인다.
        const ny = getTerrainBaseHeight(ctx, nx, nz);
        queueInstancedSlot(ctx, "village-fence", {
          x: mx,
          y: (py + ny) / 2,
          z: mz,
          rotationY: segYaw,
          pitch: Math.atan2(py - ny, segLen),
          scaleZ: Math.hypot(segLen, ny - py) / 2.2,
          wallTintHex: masonry.fence,
        });
      }
    }
  }

  // 3. 마을 입구 문주(Blender 정문 아치 GLB 우선, 폴백 유지) + 성문 배너/현판 텍스처 + 마을 푯말
  const gateDist = villageGateRadius(v);
  const gx = v.x + gateCos * gateDist;
  const gz = v.z + gateSin * gateDist;
  const perpX = -gateSin;
  const perpZ = gateCos;
  const gateHalfW = 1.95;
  const gateCosYaw = Math.cos(gateFaceYaw);
  const gateSinYaw = Math.sin(gateFaceYaw);
  const toGateWorld = (ox: number, oy: number, oz: number, lx: number, ly: number, lz: number) => ({
    x: ox + lx * gateCosYaw + lz * gateSinYaw,
    y: oy + ly,
    z: oz - lx * gateSinYaw + lz * gateCosYaw,
  });

  const gateSlot: WorldModelSlot = isStoneWall ? "village-gate-stone" : "village-gate-wood";
  const hasCustomGate = assetRegistry.hasCustomModel(gateSlot);
  const gpy = getTerrainBaseHeight(ctx, gx, gz);
  if (hasCustomGate) {
    if (gpy >= 0.05) {
      queueInstancedSlot(ctx, gateSlot, {
        x: gx,
        y: gpy,
        z: gz,
        rotationY: gateFaceYaw,
        scale: 1.0,
        roofTintHex: toneHex,
        wallTintHex: isStoneWall ? masonry.gate : toneHex,
      });
      // 석문/목문 좌우 기둥을 카메라 차폐체로 등록해 꾸미기·대화 시 기둥 뒤 가림 자동 회피
      for (const side of [-1, 1]) {
        addCameraOccluder(
          ctx,
            gx + perpX * gateHalfW * side,
          gz + perpZ * gateHalfW * side,
          isStoneWall ? 0.68 : 0.45,
          isStoneWall ? 3.4 : 2.6,
          0,
          "building",
        );
      }
    }
  } else {
    for (const side of [-1, 1]) {
      const px = gx + perpX * gateHalfW * side;
      const pz = gz + perpZ * gateHalfW * side;
      const py = getTerrainBaseHeight(ctx, px, pz);
      if (py < 0.05) continue;

      if (isStoneWall) {
        b.addBox(isGrandWall ? matMarble : matStone, [px, py + 1.05, pz], [0.61, 2.1, 0.61], [0, gateFaceYaw, 0], { castShadow: true, receiveShadow: true, color: wallShade });
        b.addBox(matStoneDark, [px, py + 2.15, pz], [0.78, 0.19, 0.78], [0, gateFaceYaw, 0]);
      } else {
        b.addCylinder(matTimber, [px, py + 0.92, pz], [0.34, 1.85, 0.34], undefined, { tapered: true, castShadow: true });
      }
      // 깃대 + 사령관 테마 색 깃발
      const poleH = isStoneWall ? 3.55 : 2.95;
      b.addCylinder(matWood, [px, py + poleH * 0.5, pz], [0.11, poleH, 0.11], undefined, { tapered: true });
      b.addSphere(matBrass, [px, py + poleH + 0.06, pz], [0.20, 0.20, 0.20]);
      registerBanner(ctx, px, py + poleH - 0.34, pz, gateFaceYaw + side * 0.4, toneHex, 0.96, 0.48);
    }

    // Tier 3+ 마을 입구 아치 횡목 / 석조 아치 상인방
    if (isStoneWall) {
      b.addBox(isGrandWall ? matMarble : matTimber, [gx, gpy + 2.26, gz], [gateHalfW * 2 + 0.72, 0.26, 0.38], [0, gateFaceYaw, 0], { castShadow: true });
      b.addBox(matRoofBase, [gx, gpy + 2.48, gz], [gateHalfW * 2 + 1.24, 0.22, 0.86], [0, gateFaceYaw, 0], { color: toneHex });
    }
  }

  // 성문 중앙 현판 & 좌/우 문장 배너 캔버스 텍스처 부착 (단면 컬링 + 양면 정방향 부착으로 뒷면 미러링 차단, path/cwd 절대 미포함)
  if (gpy >= 0.05) {
    const gatePlaqueMat = createOwnedSignMaterial(
      ctx,
        createGatePlaqueTexture(v.label, toneHex, v.overallTier),
      false,
    );
    const gateBannerMat = createOwnedSignMaterial(
      ctx,
        createGateBannerTexture(v.label, toneHex, theme, v.emblem ?? "star"),
      false,
    );

    if (hasCustomGate && isStoneWall) {
      // village-gate-stone.glb 상인방 정면(z=+0.27) & 뒷면(z=-0.53) 정방향 양면 현판 + 좌우 기둥 배너(x=±2.22, y=1.82)
      // 이맛돌 문장이 이름을 가리지 않도록 그 아래에 건다.
      const plaquePos = toGateWorld(gx, gpy, gz, 0, 2.50, 0.27);
      mountTexturedPlaque(
        ctx,
          parent,
        gatePlaqueMat,
        plaquePos.x,
        plaquePos.y,
        plaquePos.z,
        1.38,
        0.42,
        gateFaceYaw,
        0,
        stoneGatePlaqueGeo,
      );
      for (const side of [-1, 1]) {
        const bFront = toGateWorld(gx, gpy, gz, side * 2.22, 1.82, 0.005);
        mountTexturedPlaque(ctx, parent, gateBannerMat, bFront.x, bFront.y, bFront.z, 0.38, 1.18, gateFaceYaw, 0, stoneGateBannerGeo);
      }
    } else if (hasCustomGate && !isStoneWall) {
      // village-gate-wood.glb CenterPlaque 정면(z=+0.205) & 뒷면(z=+0.086) 정방향 양면 현판 + 좌우 목재 문주 양면 배너
      // 원본 판자 자리는 지붕 처마에 가리므로 들보 아래에 받침 판을 달아 이름을 건다.
      const plaquePos = toGateWorld(gx, gpy, gz, 0, 2.20, 0.205);
      const boardPos = toGateWorld(gx, gpy, gz, 0, 2.20, 0.1455);
      b.addBox(matWood, [boardPos.x, boardPos.y, boardPos.z], [1.10, 0.42, 0.10], [0, gateFaceYaw, 0], { color: masonry.fence });
      mountTexturedPlaque(
        ctx,
          parent,
        gatePlaqueMat,
        plaquePos.x,
        plaquePos.y,
        plaquePos.z,
        1.02,
        0.36,
        gateFaceYaw,
        0,
        woodGatePlaqueGeo,
      );
      for (const side of [-1, 1]) {
        const bFront = toGateWorld(gx, gpy, gz, side * 1.70, 1.75, 0.11);
        mountTexturedPlaque(
          ctx,
            parent,
          gateBannerMat,
          bFront.x,
          bFront.y,
          bFront.z,
          0.28,
          0.84,
          gateFaceYaw,
          0,
          woodGateBannerGeo,
        );
      }
    } else if (isStoneWall) {
      const plaquePos = toGateWorld(gx, gpy, gz, 0, 2.26, 0.21);
      mountTexturedPlaque(
        ctx,
          parent,
        gatePlaqueMat,
        plaquePos.x,
        plaquePos.y,
        plaquePos.z,
        1.32,
        0.38,
        gateFaceYaw,
        0,
        fallbackStoneGatePlaqueGeo,
      );
    }
  }

  // 마을 정문 양쪽 문주·상인방 카메라 가림 방지, A* 기둥 우회 콜라이더 및 입구 잔디/꽃 정리
  addGrassClearZone(ctx, gx, gz, 2.85);
  addGrassClearBox(ctx, gx, gz, 2.85, 1.65, gateFaceYaw);
  // village-gate-stone.glb 석조 기둥 중심은 ±1.54m(외곽 ±1.98m) — 중앙 1.38m 통로를 보존하면서 기둥 관통을 차단
  const gatePillarHalfOffset = hasCustomGate && isStoneWall ? 1.68 : gateHalfW;
  const gatePillarColliderR = isStoneWall ? 0.43 : 0.34;
  for (const side of [-1, 1]) {
    const pillarX = gx + perpX * gatePillarHalfOffset * side;
    const pillarZ = gz + perpZ * gatePillarHalfOffset * side;
    addCameraOccluder(ctx, gx + perpX * gateHalfW * side, gz + perpZ * gateHalfW * side, 0.72, isStoneWall ? 4.0 : 3.4, 0, "gate");
    ctx.spatial.colliders.push({ x: pillarX, z: pillarZ, r: gatePillarColliderR });
    // 문 가운데는 길이므로 접지 그림자는 기둥 발밑에만 둔다.
    if (hasCustomGate) {
      const footOffset = (isStoneWall ? 1.604 : 1.364) * side;
      addContactShadow(ctx, b, gx + perpX * footOffset, gz + perpZ * footOffset, isStoneWall ? 0.78 : 0.62);
    }
  }
  if (isStoneWall) {
    addCameraOccluder(ctx, gx, gz, 1.70, 4.0, 2.25, "gate");
  }

  // 마을 입구 푯말 (오른쪽 바깥, Blender village-signpost.glb 우선 + 사령관 약칭/문양 캔버스 텍스처)
  const signX = gx + perpX * (gateHalfW + 1.05) + gateCos * 0.45;
  const signZ = gz + perpZ * (gateHalfW + 1.05) + gateSin * 0.45;
  const signY = getTerrainBaseHeight(ctx, signX, signZ);
  if (signY >= 0.05) {
    const hasCustomSignpost = assetRegistry.hasCustomModel("village-signpost");
    if (hasCustomSignpost) {
      queueInstancedSlot(ctx, "village-signpost", {
        x: signX,
        y: signY,
        z: signZ,
        rotationY: gateFaceYaw,
        scale: 1.0,
        roofTintHex: toneHex,
      });
    } else {
      b.withFrame(signX, signY, signZ, gateFaceYaw, 1, () => {
        b.addCylinder(matBark, [0, 0.72, 0], [0.14, 1.44, 0.14], undefined, { tapered: true });
        b.addBox(matWoodLight, [0, 1.18, 0.04], [1.12, 0.42, 0.08]);
        b.addBox(matAccentBase, [0, 1.40, 0.04], [1.18, 0.08, 0.10], undefined, { color: toneHex });
      });
    }
    const villageSignMat = createOwnedSignMaterial(
      ctx,
        createVillageSignTexture(v.label, toneHex, v.overallTier, theme),
      false,
    );
    if (hasCustomSignpost) {
      // village-signpost.glb SignFace 정면 (center 0.01, 1.11, z=+0.132)
      const sp = toGateWorld(signX, signY, signZ, 0.01, 1.11, 0.132);
      const signPlaque = mountTexturedPlaque(ctx, parent, villageSignMat, sp.x, sp.y, sp.z, 0.80, 0.37, gateFaceYaw);
      customizerClearableObjects.push({ obj: signPlaque, x: signX, z: signZ, mode: "tallProp" });
    } else {
      const sp = toGateWorld(signX, signY, signZ, 0, 1.18, 0.09);
      const signPlaque = mountTexturedPlaque(ctx, parent, villageSignMat, sp.x, sp.y, sp.z, 1.02, 0.36, gateFaceYaw);
      customizerClearableObjects.push({ obj: signPlaque, x: signX, z: signZ, mode: "tallProp" });
    }
    addContactShadow(ctx, b, signX, signZ, 0.56, 0.56);
    addGrassClearZone(ctx, signX, signZ, 1.18);
    ctx.spatial.colliders.push({ x: signX, z: signZ, r: 0.34 });
  }

  // 입구 가로등 (정문 배너 ±1.70·처마 ±1.92와 충분한 외곽·전방 여유 확보 + 별빛 연못·착지 지점 비겹침 가드)
  const pondLandingX = STARLIGHT_POND_POS.x + 0.1;
  const pondLandingZ = STARLIGHT_POND_POS.z + 2.55;
  const isClearOfPond = (x: number, z: number): boolean =>
    Math.hypot(x - pondLandingX, z - pondLandingZ) >= 3.5
    && Math.hypot(x - STARLIGHT_POND_POS.x, z - STARLIGHT_POND_POS.z) >= 3.5;
  const lampX = gx - perpX * (gateHalfW + 1.95) + gateCos * 1.45;
  const lampZ = gz - perpZ * (gateHalfW + 1.95) + gateSin * 1.45;
  if (isClearOfPond(lampX, lampZ)) {
    addHangingStreetlamp(ctx, b, lampX, lampZ, gateFaceYaw + Math.PI * 0.22, true);
    ctx.spatial.colliders.push({ x: lampX, z: lampZ, r: 0.32 });
  }
  if (isCitadelBiome || isAutumnBiome || isSnowTheme) {
    const rightLampX = gx + perpX * (gateHalfW + 2.15) + gateCos * 1.45;
    const rightLampZ = gz + perpZ * (gateHalfW + 2.15) + gateSin * 1.45;
    if (isClearOfPond(rightLampX, rightLampZ)) {
      addHangingStreetlamp(ctx, b, rightLampX, rightLampZ, gateFaceYaw - Math.PI * 0.22, isAutumnBiome || isSnowTheme);
      ctx.spatial.colliders.push({ x: rightLampX, z: rightLampZ, r: 0.32 });
    }
  }
  // 외곽 2·3링 소규모 마을(Tier 0~2) 정문 아치 하부 은은한 호박빛 라이트 풀 (동적 PointLight 미추가, nightFactor 연동)
  if (v.overallTier <= 2 && gpy >= 0.05) {
    const gatePoolX = gx + gateCos * 0.35;
    const gatePoolZ = gz + gateSin * 0.35;
    const gatePoolY = Math.max(gpy, getTerrainBaseHeight(ctx, gatePoolX, gatePoolZ));
    windowGroundAnchors.push({
      x: gatePoolX,
      y: gatePoolY,
      z: gatePoolZ,
      yaw: gateFaceYaw,
      width: 4.35,
      depth: 3.45,
    });
  }

  // 3a. 마을 내부 자연 판석·자갈 디딤돌 패스 (석재 미포장 저티어 마을만 유지; 석재 포장 광장 내부 중복 디딤돌 생략)
  if (!useFlagstoneGround) {
    const pathFlagPalette = isCitadelBiome || isSnowTheme
      ? [0xd5dde5, 0xc7d1db, 0xbfc9d4]
      : isSakuraBiome
        ? [0xe2d3cf, 0xd4c6bf, 0xc9bdb5]
        : [0xd5cbb8, 0xc8bfa9, 0xbeb5a3, 0xcfc4b0];
    const laySteppingPath = (ax: number, az: number, bx: number, bz: number, startMargin: number, endMargin: number) => {
      const dx = bx - ax;
      const dz = bz - az;
      const dist = Math.hypot(dx, dz);
      const usable = dist - startMargin - endMargin;
      if (usable < 0.55) return;
      const steps = Math.max(2, Math.round(usable / 0.94));
      const dirX = dx / dist;
      const dirZ = dz / dist;
      const latX = -dirZ;
      const latZ = dirX;
      for (let si = 0; si <= steps; si += 1) {
        const dAlong = startMargin + (si / steps) * usable;
        const jitter = ((si % 2 === 0 ? 1 : -1) * 0.16) + (hash2(ax + si, az - si) - 0.5) * 0.12;
        const sx = ax + dirX * dAlong + latX * jitter;
        const sz = az + dirZ * dAlong + latZ * jitter;
        const sy = getTerrainBaseHeight(ctx, sx, sz);
        if (sy < 0.05) continue;
        queueInstancedSlot(ctx, "village-flag", {
          x: sx,
          y: sy + 0.014,
          z: sz,
          rotationY: hash2(sx, sz) * Math.PI * 2,
          scale: 0.84 + hash2(sx * 2.1, sz * 1.9) * 0.2,
          wallTintHex: pathFlagPalette[si % pathFlagPalette.length],
        });
      }
    };
    laySteppingPath(gx, gz, v.x, v.z, 0.75, 1.35);
    for (const district of v.districts) {
      laySteppingPath(v.x, v.z, district.x, district.z, 1.35, Math.max(1.55, district.radius * 0.66));
    }
  }

  // 3b. 루틴 풍차 ((routineTotalCount ?? routineCount) > 0): 마을 입구 좌측 외곽에 미니 목조 풍차탑 + 회전 날개
  const routineTotal = v.routineTotalCount ?? v.routineCount;
  if (routineTotal > 0) {
    const { x: mx, z: mz } = computeVillageWindmillPos(v);
    const my = getTerrainBaseHeight(ctx, mx, mz);
    if (my >= 0.05) {
      const millYaw = gateFaceYaw;
      b.withFrame(mx, my, mz, millYaw, 1, () => {
        b.addCylinder(matStone, [0, 0.34, 0], [1.61, 0.68, 1.61], undefined, { tapered: true, castShadow: true, receiveShadow: true, color: wallShade });
        b.addCylinder(matPlasterWarm, [0, 1.48, 0], [1.24, 1.72, 1.24], undefined, { tapered: true, castShadow: true, receiveShadow: true });
        b.addCylinder(matWood, [0, 0.68, 0], [1.42, 0.16, 1.42], undefined, { color: 0xe0b59b });
        b.addCone(matRoofBase, [0, 2.78, 0], [1.48, 1.00, 1.48], undefined, { color: toneHex, castShadow: true });
        b.addSphere(matBrass, [0, 3.30, 0], [0.16, 0.20, 0.16]);
        // 외벽(y=1.42 기준 반경 ~0.54m) 밖으로 돌출되는 4면 격자 창(matLanternGlass) + 처마 걸이 등불
        // 정면(+Z) 날개 회전면(z=0.82)과 충분한 여유를 두고 전방·측면·후면 모두에서 야간 창빛이 켜지도록 배치한다.
        const winAngles = [0, Math.PI * 0.5, Math.PI, -Math.PI * 0.5];
        const winY = 1.42;
        const winR = 0.54;
        for (let wi = 0; wi < winAngles.length; wi += 1) {
          const wa = winAngles[wi]!;
          const sinA = Math.sin(wa);
          const cosA = Math.cos(wa);
          b.withFrame(sinA * winR, winY, cosA * winR, wa, 0.54, () => {
            addWindowLattice(ctx, b, matLanternGlass);
            b.addBox(matWood, [0, -0.46, 0.04], [0.91, 0.12, 0.33]);
          });
        }
        for (const eaveSide of [-1, 1]) {
          const ex = eaveSide * 0.56;
          b.addBox(matIron, [eaveSide * 0.49, 2.18, 0], [0.18, 0.032, 0.032]);
          b.addCylinder(matIron, [ex, 2.13, 0], [0.024, 0.09, 0.024]);
          b.addCylinder(matLanternGlass, [ex, 2.02, 0], [0.13, 0.17, 0.13]);
          b.addCone(matIron, [ex, 2.12, 0], [0.18, 0.06, 0.18]);
        }
        b.addCylinder(matTimber, [0, 2.18, 0.58], [0.15, 0.42, 0.15], [Math.PI * 0.5, 0, 0]);
        b.addSphere(matBrass, [0, 2.18, 0.80], [0.18, 0.18, 0.18]);
      });
      addContactShadow(ctx, b, mx, mz, 1.15, 1.15);
      addGrassClearZone(ctx, mx, mz, 1.45);
      addCameraOccluder(ctx, mx, mz, 1.0, 3.4, 0, "building");
      ctx.spatial.colliders.push({ x: mx, z: mz, r: 0.95 });
      if (ctx.live.animatedRoutineWindmills.length < MAX_ROUTINE_WINDMILLS) {
        const sinYaw = Math.sin(millYaw);
        const cosYaw = Math.cos(millYaw);
        const axleX = mx + sinYaw * 0.82;
        const axleZ = mz + cosYaw * 0.82;
        const initialPhase = mx * 0.21 + mz * 0.17;
        const initialSpeed = v.routineRunning
          ? 2.85
          : v.routineCount > 0
            ? 1.05
            : 0.08;
        ctx.live.animatedRoutineWindmills.push({
          villageId: v.id,
          baseX: mx,
          baseY: my,
          baseZ: mz,
          x: axleX,
          y: my + 2.18,
          z: axleZ,
          lanternX: mx + sinYaw * 0.72,
          lanternY: my + 1.38,
          lanternZ: mz + cosYaw * 0.72,
          // 마을 담장·가로등 반대편(전방 우측 개방 공간)에 작고 단정한 알림 표식 배치
          markerX: mx - cosYaw * 0.98 + sinYaw * 0.36,
          markerY: my + 2.86,
          markerZ: mz + sinYaw * 0.98 + cosYaw * 0.36,
          faceYaw: millYaw,
          phase: initialPhase,
          angle: initialPhase,
          currentSpeed: initialSpeed,
          runningGlow: v.routineRunning ? 1 : 0,
          attentionFade: v.routineNeedsAttention ? 1 : 0,
        });
      }
    }
  }

  // 3c·3d 황금 업적 기념비 · 벚꽃 등불 아치 · 트로피 동상은
  // `syncVillageTrophies` 증분 레이어에서 사령관 마을 단위로 독립 갱신한다(목표 완료 시 전체 월드 리빌드 차단).

  // 4. 내부 Theater 구역(District) 건축물 배치
  if (v.districts.length === 0) {
    // 미배정 사령관 마을: 개척 대기 아늑한 벤치 & 모닥불 쉼터
    addWoodenBench(ctx, b, v.x - perpX * 2.1, v.z - perpZ * 2.1, gateFaceYaw + 0.6);
    const fireX = v.x - gateCos * 2.2;
    const fireZ = v.z - gateSin * 2.2;
    const fireY = getTerrainBaseHeight(ctx, fireX, fireZ);
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2;
      b.addDodeca(matStone, [fireX + Math.cos(a) * 0.48, fireY + 0.07, fireZ + Math.sin(a) * 0.48], [0.28, 0.16, 0.24], undefined, { flat: true });
    }
    registerFlame(ctx, fireX, fireY + 0.10, fireZ, 0.68);
  } else {
    for (let di = 0; di < v.districts.length; di += 1) {
      buildDistrict(ctx, b, parent, v.districts[di]!, theme, v.overallTier, di);
    }
  }

  // 4b. (#2) 마을 중정 생활 밀도 소품 (벤치 · 화단 · Tier 1~3 공방 통/상자 · Tier 4~5 석조 화로대)
  // 건물·정문·중앙 광장을 피한 열린 중정 슬롯에 자동 배치해 "실제 살아 숨쉬는 마을" 밀도를 만든다.
  const courtyardPropSlots: readonly [number, number, "bench" | "flower" | "craft"][] = [
    [v.gateAngle + 0.92, v.radius - 1.95, "bench"],
    [v.gateAngle - 0.92, v.radius - 1.95, "bench"],
    [v.gateAngle + 1.55, Math.min(4.2, v.radius * 0.48), "flower"],
    [v.gateAngle - 1.55, Math.min(4.2, v.radius * 0.48), "flower"],
    [v.gateAngle + 0.56, v.radius - 1.75, "craft"],
    [v.gateAngle - 0.56, v.radius - 1.75, "craft"],
  ];
  let placedCourtyardProps = 0;
  for (const [ang, dist, kind] of courtyardPropSlots) {
    if (placedCourtyardProps >= 5) break;
    const px = v.x + Math.cos(ang) * dist;
    const pz = v.z + Math.sin(ang) * dist;
    const py = getTerrainBaseHeight(ctx, px, pz);
    if (py < 0.05) continue;
    if (Math.hypot(px - v.x, pz - v.z) < 2.65) continue;
    if (Math.hypot(px - gx, pz - gz) < 2.65) continue;
    if (v.districts.some((d) => Math.hypot(px - d.x, pz - d.z) < d.radius * 0.72 + 1.15)) continue;
    if (ctx.spatial.colliders.some((c) => Math.hypot(px - c.x, pz - c.z) < c.r + 0.95)) continue;

    const faceCenterYaw = Math.atan2(v.x - px, v.z - pz);
    if (kind === "bench") {
      addWoodenBench(ctx, b, px, pz, faceCenterYaw);
    } else if (kind === "flower") {
      addStorybookFlowerbed(ctx, b, px, pz, faceCenterYaw, 0.92, isSakuraBiome);
      addContactShadow(ctx, b, px, pz, 0.68, 0.68);
    } else if (v.overallTier >= 4) {
      // 창에 불이 드는 석등
      queueInstancedSlot(ctx, "village-lantern", { x: px, y: py, z: pz, rotationY: faceCenterYaw, wallTintHex: masonry.coping });
      addContactShadow(ctx, b, px, pz, 0.44, 0.44);
      ctx.spatial.colliders.push({ x: px, z: pz, r: 0.46 });
    } else {
      // 정문 한쪽은 통과 상자, 낮은 등급의 다른 쪽은 장작 헛간
      const woodpile = v.overallTier <= 2 && ang < v.gateAngle;
      queueInstancedSlot(ctx, woodpile ? "village-woodpile" : "village-yard", {
        x: px, y: py, z: pz, rotationY: faceCenterYaw, roofTintHex: toneHex,
      });
      addContactShadow(ctx, b, px, pz, 0.64, 0.56);
      ctx.spatial.colliders.push({ x: px, z: pz, r: 0.48 });
    }
    placedCourtyardProps += 1;
  }

  dressCourtyardEdge(ctx, b, v, boundaryR, isStoneWall, masonry.post);

  // 마을 광장 장식 화단 (flowerbed.glb — 벚꽃 바이옴이면 화단 추가 강조, 설원 테마는 눈 덮인 이끼 돌 악센트)
  if (isSnowTheme) {
    for (const side of [-1, 1]) {
      const mAng = v.gateAngle + Math.PI + side * 0.48;
      const mx = v.x + Math.cos(mAng) * (v.radius + 1.25);
      const mz = v.z + Math.sin(mAng) * (v.radius + 1.25);
      const my = getTerrainBaseHeight(ctx, mx, mz);
      if (my >= 0.08) {
        b.addDodeca(matSnowCap, [mx, my + 0.20, mz], [1.28, 0.46, 1.05], [0.1, mAng, 0], { flat: true, receiveShadow: true });
        b.addDodeca(matStone, [mx + 0.42 * side, my + 0.16, mz + 0.22], [0.64, 0.34, 0.56], [0.2, mAng, 0.1], { flat: true, receiveShadow: true });
        addGrassClearZone(ctx, mx, mz, 1.15);
      }
    }
  } else {
    const fbOffsets: readonly [number, number][] = isSakuraBiome
      ? [
          [perpX * 2.55 + gateCos * 1.65, perpZ * 2.55 + gateSin * 1.65],
          [-perpX * 2.55 + gateCos * 1.65, -perpZ * 2.55 + gateSin * 1.65],
          [perpX * 2.45 - gateCos * 1.55, perpZ * 2.45 - gateSin * 1.55],
          [-perpX * 2.45 - gateCos * 1.55, -perpZ * 2.45 - gateSin * 1.55],
        ]
      : [
          [perpX * 2.65 + gateCos * 1.45, perpZ * 2.65 + gateSin * 1.45],
          [-perpX * 2.65 + gateCos * 1.45, -perpZ * 2.65 + gateSin * 1.45],
        ];
    for (const [ox, oz] of fbOffsets) {
      const fbx = v.x + ox;
      const fbz = v.z + oz;
      const overlapsDistrict = v.districts.some((d) => Math.hypot(fbx - d.x, fbz - d.z) < d.radius * 0.72 + 0.85);
      if (overlapsDistrict) continue;
      const fby = getTerrainBaseHeight(ctx, fbx, fbz);
      if (fby < 0.05) continue;
      addStorybookFlowerbed(ctx, b, fbx, fbz, hash2(fbx, fbz) * Math.PI * 2, isSakuraBiome ? 0.96 : 0.86, isSakuraBiome);
      addContactShadow(ctx, b, fbx, fbz, 0.94, 0.94);
      addGrassClearZone(ctx, fbx, fbz, 1.15);
    }
  }

  // 마을 외곽 장식 나무 (바이옴·이름 키워드별 수종 차별화 + 울타리 v.radius-0.15 비간섭 반경 + 도로/시냇물/인접 마을·입구 시야 회랑 회피 가드)
  const canPlaceVillageEdgeTree = (tx: number, tz: number): boolean => {
    if (isInBrookChannel(tx, tz, 1.5)) return false;
    if (isInVillageEntranceSightCorridor(ctx, tx, tz)) return false;
    const rd = minRoadDistance(ctx, tx, tz);
    if (rd.dist < rd.halfWidth + 1.35) return false;
    for (let oi = 0; oi < ctx.core.currentVillages.length; oi += 1) {
      const other = ctx.core.currentVillages[oi]!;
      if (other.id === v.id) continue;
      if (Math.hypot(tx - other.x, tz - other.z) < other.radius + 2.2) return false;
    }
    return true;
  };
  for (const side of [-1, 1]) {
    const tAng = v.gateAngle + Math.PI + side * 0.92;
    const tx = v.x + Math.cos(tAng) * (v.radius + 2.40);
    const tz = v.z + Math.sin(tAng) * (v.radius + 2.40);
    if (!canPlaceVillageEdgeTree(tx, tz)) continue;
    const kind = isSnowTheme
      ? "snow-pine"
      : isAutumnBiome
        ? "autumn"
        : isSakuraBiome
          ? "blossom"
          : isCitadelBiome
            ? "pine"
            : (v.tone === "rose" || v.tone === "plum" ? "blossom" : side > 0 ? "oak" : "pine");
    addTree(ctx, b, parent, tx, tz, isSakuraBiome || isAutumnBiome || isSnowTheme ? 1.08 : 0.96, kind, true);
  }
  if (isSakuraBiome || isAutumnBiome || isSnowTheme) {
    // 측면 프레이밍 나무는 입구 카메라 시야 회랑 밖(gateAngle ± 1.12 rad, radius + 2.65m)에 배치해 착지 직후 시야 가림·울타리 간섭 동시 차단
    for (const side of [-1, 1]) {
      if (side < 0 && (v.routineTotalCount ?? v.routineCount) > 0) continue;
      const eAng = v.gateAngle + side * 1.12;
      const tx = v.x + Math.cos(eAng) * (v.radius + 2.65);
      const tz = v.z + Math.sin(eAng) * (v.radius + 2.65);
      if (!isInVillageEntranceSightCorridor(ctx, tx, tz) && canPlaceVillageEdgeTree(tx, tz)) {
        const sideKind = isSnowTheme ? "snow-pine" : isAutumnBiome ? "autumn" : "blossom";
        addTree(ctx, b, parent, tx, tz, 1.05, sideKind, true);
      }
      if (isAutumnBiome) {
        const bAng = v.gateAngle + Math.PI + side * 0.42;
        const bx = v.x + Math.cos(bAng) * (v.radius + 1.35);
        const bz = v.z + Math.sin(bAng) * (v.radius + 1.35);
        const by = getTerrainBaseHeight(ctx, bx, bz);
        if (by >= 0.08) {
          b.addDodeca(matFoliageBase, [bx, by + 0.28, bz], [1.05, 0.72, 0.96], undefined, { color: 0xe87b22, receiveShadow: true });
          b.addDodeca(matFoliageBase, [bx + 0.32, by + 0.22, bz + 0.16], [0.68, 0.58, 0.68], undefined, { color: 0xf5ba32, receiveShadow: true });
          addContactShadow(ctx, b, bx, bz, 0.85, 0.78);
          addGrassClearZone(ctx, bx, bz, 0.95);
        }
      }
    }
    if (isAutumnBiome) {
      // 가을 단풍 마을 마당 가장자리 낙엽 산포 (기존 matFoliageBase 배칭 공유, 추가 draw call 0)
      const leafPalette = [0xd94832, 0xe87b22, 0xf5ba32] as const;
      const leafSeed = Math.abs(Math.sin(v.x * 12.9898 + v.z * 78.233)) * 6.283185;
      for (let li = 0; li < 20; li += 1) {
        const ang = (li / 20) * Math.PI * 2 + leafSeed + Math.sin(li * 3.7) * 0.14;
        let dGate = Math.abs(Math.atan2(Math.sin(ang - v.gateAngle), Math.cos(ang - v.gateAngle)));
        if (dGate < 0.34) continue;
        const rDist = v.radius - 0.85 + ((li * 0.37) % 1) * 2.15;
        const lx = v.x + Math.cos(ang) * rDist;
        const lz = v.z + Math.sin(ang) * rDist;
        const ly = getTerrainBaseHeight(ctx, lx, lz);
        if (ly < 0.08) continue;
        const lw = 0.24 + (li % 3) * 0.07;
        const ld = 0.18 + ((li + 1) % 3) * 0.06;
        const rotY = ang + (li % 5) * 0.62;
        b.addBox(matFoliageBase, [lx, ly + 0.022, lz], [lw, 0.024, ld], [0, rotY, 0], {
          color: leafPalette[li % leafPalette.length]!,
          receiveShadow: true,
        });
      }
    }
  }
}

/** 담과 울타리 안쪽 빈 가장자리를 채운다. 모두 무릎 아래 높이라 충돌체 없이 화단처럼 지나다닌다. */
function dressCourtyardEdge(ctx: SceneContext, b: InstancedBucketBuilder, v: WorldVillageSpec, boundaryR: number, isStoneWall: boolean, stoneHex: number): void {
  const monument = computeVillageTrophyStatuePos(v);
  const placed: { x: number; z: number; r: number }[] = [{ x: monument.x, z: monument.z, r: 1.3 }];
  const put = (slot: WorldModelSlot, angle: number, dist: number, reach: number, yawOffset: number, scale = 1): boolean => {
    const x = v.x + Math.cos(angle) * dist;
    const z = v.z + Math.sin(angle) * dist;
    const gateGap = Math.abs(Math.atan2(Math.sin(angle - v.gateAngle), Math.cos(angle - v.gateAngle)));
    if (gateGap * dist < reach + 2.3) return false;
    if (v.districts.some((d) => Math.hypot(x - d.x, z - d.z) < d.radius * 0.74 + reach)) return false;
    if (placed.some((p) => Math.hypot(x - p.x, z - p.z) < p.r + reach)) return false;
    // 담 자신의 충돌체는 빼고, 벤치와 통·석등을 비켜 놓는다.
    if (ctx.spatial.colliders.some((c) => Math.hypot(c.x - v.x, c.z - v.z) < boundaryR - 0.5 && Math.hypot(x - c.x, z - c.z) < c.r + reach)) return false;
    const y = getTerrainBaseHeight(ctx, x, z);
    if (y < 0.05 || isInBrookChannel(x, z, 0.4)) return false;
    placed.push({ x, z, r: reach });
    queueInstancedSlot(ctx, slot, { x, y, z, rotationY: Math.atan2(v.x - x, v.z - z) + yawOffset, scale, wallTintHex: stoneHex });
    if (reach > 0.6) addContactShadow(ctx, b, x, z, reach, 0.62, Math.atan2(v.x - x, v.z - z));
    return true;
  };
  if (isStoneWall) {
    for (let i = 0; i < 20; i += 1) {
      if (i % 5 !== 4) put("village-bed", v.gateAngle + Math.PI + (i / 20) * Math.PI * 2, boundaryR - 0.5, 1.06, -Math.PI / 2, 0.96);
    }
    return;
  }
  // 등급이 낮을수록 구역이 비어 있으므로 텃밭을 더 가꾼다.
  let gardens = v.overallTier === 0 ? 3 : 2;
  for (const turn of [0, 1.05, -1.05, 0.55, -0.55, 1.6, -1.6, 2.1, -2.1]) {
    if (gardens > 0 && put("village-garden", v.gateAngle + Math.PI + turn, boundaryR - 0.85, 1.1, 0)) gardens -= 1;
  }
  for (let i = 0; i < 26; i += 1) {
    const seed = hash2(v.x + i * 3.7, v.z - i * 2.3);
    put("village-tuft", i * 2.39996 + seed, 2.9 + (boundaryR - 3.3) * Math.sqrt((i + 0.5) / 26), 0.42, seed * 6, 0.8 + seed * 0.45);
  }
}

/** 기존 Objective 초원 공방 캠프 및 사령관 정원 파빌리온 구축 */
export function buildZoneStructures(ctx: SceneContext, b: InstancedBucketBuilder, parent: Group, zone: WorldZoneSpec): void {
  const { matAccentBase, matBrass, matLanternGlass, matPlaster, matRoofBase, matStone, matStoneDark, matWood } = ctx.materials;
  if (zone.kind === "garden") {
    const gy = getTerrainBaseHeight(ctx, zone.x, zone.z);
    b.withFrame(zone.x, gy, zone.z, 0, 1, () => {
      b.addCylinder(matStoneDark, [0, 0.09, 0], [5.1, 0.18, 5.1], undefined, { tapered: true, receiveShadow: true });
      b.addCylinder(matStone, [0, 0.26, 0], [4.45, 0.24, 4.45], undefined, { tapered: true, receiveShadow: true });
      // 기단과 여섯 기둥의 자리는 그대로 두고 주초와 공포로 처마를 받친다.
      for (let k = 0; k < 6; k += 1) {
        const a = k * Math.PI / 3 + 0.26;
        b.withFrame(Math.cos(a) * 1.72, 0, Math.sin(a) * 1.72, Math.PI / 2 - a, 1, () => {
          b.addCylinder(matPlaster, [0, 1.28, 0], [0.30, 1.85, 0.30], undefined, { castShadow: true, color: 0xffe7b4 });
          b.addCylinder(matWood, [0, 0.52, 0], [0.44, 0.31, 0.44]);
          for (const y of [0.68, 1.98]) {
            b.addCylinder(matAccentBase, [0, y, 0], [0.35, 0.11, 0.35], undefined, { color: 0x229b91 });
          }
          b.addBox(matWood, [0, 2.10, 0.16], [0.29, 0.18, 1.05]);
          for (const side of [-1, 1]) {
            b.addBox(matWood, [0.27 * side, 1.98, -0.07], [0.58, 0.13, 0.15], [0, 0, side * 0.66]);
          }
          b.addCylinder(matLanternGlass, [0, 1.90, 0.54], [0.22, 0.27, 0.22]);
          b.addCylinder(matWood, [0, 1.75, 0.54], [0.20, 0.06, 0.20]);
        });
      }
      b.addCylinder(matWood, [0, 2.24, 0], [4.30, 0.22, 4.30]);
      // 완만한 아랫단 위에 푸른 기와를 포개 멀리서도 처마 선을 남긴다.
      b.addCone(matRoofBase, [0, 2.64, 0], [5.02, 0.70, 5.02], undefined, { color: 0x26609d, castShadow: true });
      b.addCone(matRoofBase, [0, 2.95, 0], [3.65, 0.94, 3.65], undefined, { color: 0x268cc0, castShadow: true });
      b.addCone(matRoofBase, [0, 3.33, 0], [2.04, 0.92, 2.04], undefined, { color: TONE_ROOF_HEX.cerulean, castShadow: true });
      for (let i = 0; i < 24; i++) {
        b.withFrame(0, 0, 0, i * Math.PI / 12, 1, () => {
          b.addBox(matAccentBase, [0, 2.33, 2.33], [0.59, 0.15, 0.38], [0.16, 0, 0], {
            color: [0x328ac0, 0x2577ac, 0x359ace][i % 3],
          });
        });
      }
      b.addSphere(matBrass, [0, 3.74, 0], [0.33, 0.33, 0.33]);
    });
    addContactShadow(ctx, b, zone.x, zone.z, 3.05, 3.05);
    addGrassClearZone(ctx, zone.x, zone.z, 3.25);
    addCameraOccluder(ctx, zone.x, zone.z, 2.2, 3.8);
    addWoodenBench(ctx, b, zone.x - 3.1, zone.z + 0.6, 0.65);
    addTree(ctx, b, parent, zone.x + 3.6, zone.z + 1.2, 1.12, "blossom");
    addTree(ctx, b, parent, zone.x - 3.6, zone.z + 2.0, 1.02, "blossom");
    addHangingStreetlamp(ctx, b, zone.x - 3.6, zone.z - 1.6, 0.4);
    return;
  }

  // outpost는 `syncOutposts` 증분 레이어가 독립 생성·애니메이션·해제한다.
}

/** 석재 미포장 마을 정문 앞 디딤돌을 놓는다. */
export function placeGateWelcomeStones(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { villages } = pass;

  // 4a-1b. 저티어(석재 미포장) 마을 정문 앞마당 웰컴 디딤돌 (진입 흙길 한가운데 고립 디딤돌 방지 · 정문 아치에 직결)
  const gateWelcomePalette = [0xd5cbb8, 0xc8bfa9, 0xbeb5a3];
  for (let vi = 0; vi < villages.length; vi += 1) {
    const v = villages[vi]!;
    if (isStonePavedVillage(v)) continue;
    const gCos = Math.cos(v.gateAngle);
    const gSin = Math.sin(v.gateAngle);
    const latX = -gSin;
    const latZ = gCos;
    for (let si = 0; si < 3; si += 1) {
      const distFromCenter = v.radius + 0.72 + si * 0.82;
      const latOff = (si % 2 === 0 ? 1 : -1) * 0.16;
      const sx = v.x + gCos * distFromCenter + latX * latOff;
      const sz = v.z + gSin * distFromCenter + latZ * latOff;
      if (isInBrookChannel(sx, sz, 1.4)) continue;
      const sy = getTerrainBaseHeight(ctx, sx, sz);
      if (sy < 0.14) continue;
      queueInstancedSlot(ctx, "village-flag", {
        x: sx,
        y: sy + 0.02,
        z: sz,
        rotationY: hash2(sx, sz) * Math.PI * 2,
        scale: 0.76 - si * 0.05,
        wallTintHex: gateWelcomePalette[si % gateWelcomePalette.length],
      });
    }
  }
}

export function raycastDistrict(ctx: SceneContext, raycaster: Raycaster): WorldDistrictSpec | null {
  const { districtRaycastScratch } = ctx.architecture;
  if (ctx.architecture.districtHitTargets.length === 0) return null;
  districtRaycastScratch.length = 0;
  raycaster.intersectObjects(ctx.architecture.districtHitTargets, false, districtRaycastScratch);
  if (districtRaycastScratch.length === 0) return null;
  const hitObj = districtRaycastScratch[0]!.object;
  return (hitObj.userData["district"] as WorldDistrictSpec | undefined) ?? null;
}
