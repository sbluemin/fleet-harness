/** 구역·마을 동기화와 정적 월드 리빌드 순서. */

import { type Color, Group, type Object3D } from "three";

import type { WorldVillageSpec, WorldZoneSpec } from "../../../shared/world-types.js";
import { createInstancedBucketBuilder, disposeObjectTree, type InstancedBucketBuilder } from "../instanced-buckets.js";
import { NAVAL_BASE_ENABLED, NAVAL_WALK_ROADS } from "../regions/naval-base/layout.js";
import { NAVAL_BASE_STRUCTURES } from "../regions/naval-base/structures.js";
import { WORLD_MAIN_ROADS, WORLD_ROAD_LINKS } from "../world-layout.js";
import type { NavRoad } from "../world-road-graph.js";
import { WORLD_PLAY_RADIUS } from "../world-scale.js";
import { syncVillageBiomeParticlesInternal, triggerDistrictCelebration } from "./scene-ambient.js";
import { buildVillage, buildZoneStructures, placeGateWelcomeStones, pruneCourtyards } from "./scene-architecture.js";
import type { SceneContext } from "./scene-context.js";
import { mountInstanceRanges, rangeSpanFor, resetInstanceRanges } from "./scene-instance-range.js";
import { rebuildMergedDynamicState, syncOutposts, syncVillageTrophies } from "./scene-dynamic-layers.js";
import { rebuildFauna } from "./scene-fauna.js";
import { mountFlowerbeds, placePlazaFlowerbeds } from "./scene-flowerbeds.js";
import { applyHighlightMesh, syncHoverVisualTarget } from "./scene-highlight.js";
import {
  buildOuterHilltopLandmarks,
  placeFoothillCrags,
  placeHillWindmills,
  placeMeadowGlades,
  placeRuinArches,
} from "./scene-landmarks.js";
import { resetLiveInstances, syncLiveVillageStates } from "./scene-live-status.js";
import { mountInstancedGlbSlots } from "./scene-lod.js";
import { freezeStaticObjectTree } from "./scene-math.js";
import { placeMeadowDressing } from "./scene-meadow-dressing.js";
import type { PlacedField } from "./scene-placed-field.js";
import { buildGrandGuildHall, buildPlazaCommons } from "./scene-plaza.js";
import { placeHeroBoulders, placeInnerHayBales, placeOuterHayBales, placePergolas } from "./scene-props.js";
import { addRegionStatics, releaseNavalStructures } from "./scene-regions.js";
import {
  buildRoadNetwork,
  dressRoadsides,
  mountRoadRibbon,
  placeCrossroadSigns,
  placeRoadMilestones,
  placeRoadsideProps,
} from "./scene-roads.js";
import { clearSightEntries, markSightDirty } from "./scene-sight-culling.js";
import { disposeDynamicSignResources } from "./scene-signage.js";
import {
  addCameraOccluder,
  addGrassClearBox,
  rebuildColliderSpatialIndex,
  rebuildGrassClearSpatialIndices,
  rebuildOccluderSpatialIndex,
} from "./scene-spatial.js";
import {
  getTerrainBaseHeight,
  isOnDeck,
  isGroundBlocked,
  paintTerrain,
  syncTerrainTerraceCaches,
} from "./scene-terrain.js";
import {
  beginScatterTracking,
  placeInnerParkFlora,
  placeWildflowerClusters,
  plantForestGroves,
  plantPlazaBushes,
  plantPlazaTrees,
  plantRiversideTrees,
  startReplanting,
} from "./scene-vegetation.js";
import {
  buildBrookBridgesAndFlora,
  buildFishingSpotMarkers,
  collectBrookWarmLights,
  placeBrookSteppingStones,
} from "./scene-water.js";

/** 정적 월드 리빌드 1회 동안 단계 함수들이 주고받는 값. 단계는 rebuildWorld()의 호출 순서대로 채운다. */
export interface WorldRebuildPass {
  readonly zones: readonly WorldZoneSpec[];
  readonly villages: readonly WorldVillageSpec[];
  worldEpochGroup: Group;
  eastSouth: { x: number; z: number; };
  westSouth: { x: number; z: number; };
  cGrassGold: Color;
  cGrassDeep: Color;
  tmpCol: Color;
  bucketBuilder: InstancedBucketBuilder;
  placedTrees: PlacedField;
  /** 들꽃을 둥글게 심는 자리. `hasModel`은 들꽃 모델까지 이미 놓은 자리다. */
  gladeFlowerAnchors: { readonly x: number; readonly z: number; readonly count: number; readonly minR: number; readonly spread: number; readonly hasModel?: boolean }[];
  placedMicroProps: PlacedField;
  dummy: Object3D;
}

/** 이전 에포크 트리를 해제하고 수집 버퍼를 비운다. */
function resetWorldEpoch(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry, dynamicWorldGroup } = ctx.core;
  const { flowerbedPlacements } = ctx.flowerbeds;
  const {
    campfireGroundAnchors, customBladePivots, districtHitGroup, lampGroundAnchors, streetlampAnchors,
    streetlampPoles, windowGroundAnchors,
  } = ctx.architecture;
  const { hiddenStaticPropMatrices } = ctx.dynamicLayers;
  const { districtGitFlagAnchors } = ctx.live;
  const {
    customizerClearableObjects, customizerGlbClearGroups, customizerHiddenGlbMatrices, customizerHiddenObjects,
  } = ctx.customizer;
  const { lodInstancedMeshes } = ctx.lod;
  const { villages, zones } = pass;
  clearSightEntries(ctx);
  disposeDynamicSignResources(ctx);
  while (dynamicWorldGroup.children.length > 0) {
    const child = dynamicWorldGroup.children[0]!;
    dynamicWorldGroup.remove(child);
    if (child !== districtHitGroup) {
      disposeObjectTree(child);
    }
  }
  if (NAVAL_BASE_ENABLED) releaseNavalStructures(ctx);
  // 리빌드마다 새 에포크 컨테이너를 부여해 이전 티어/스냅샷의 비동기 GLB(예: village-gate-wood)가 겹쳐 마운트되지 않게 차단
  const worldEpochGroup = (pass.worldEpochGroup = new Group());
  worldEpochGroup.name = "meadow-world-epoch";
  dynamicWorldGroup.add(worldEpochGroup);
  ctx.water.lilypadGroup = new Group();
  ctx.water.lilypadGroup.name = "meadow-brook-lilypads";
  ctx.water.lilypadGroup.visible = ctx.core.snowStrength <= 0.5;
  worldEpochGroup.add(ctx.water.lilypadGroup);
  ctx.water.iceHoleGroup = new Group();
  ctx.water.iceHoleGroup.name = "meadow-brook-ice-holes";
  ctx.water.iceHoleGroup.visible = ctx.core.snowStrength > 0.5;
  worldEpochGroup.add(ctx.water.iceHoleGroup);
  districtHitGroup.clear();
  dynamicWorldGroup.add(districtHitGroup);
  lodInstancedMeshes.length = 0;
  hiddenStaticPropMatrices.clear();
  customizerGlbClearGroups.length = 0;
  customizerHiddenGlbMatrices.clear();
  for (let i = customizerClearableObjects.length - 1; i >= 0; i -= 1) {
    const item = customizerClearableObjects[i]!;
    if (!item.ownerId) {
      customizerHiddenObjects.delete(item.obj);
      customizerClearableObjects.splice(i, 1);
    }
  }
  flowerbedPlacements.length = 0;
  streetlampAnchors.length = 0;
  streetlampPoles.length = 0;
  lampGroundAnchors.length = 0;
  campfireGroundAnchors.length = 0;
  windowGroundAnchors.length = 0;
  ctx.spatial.colliders = [];
  ctx.spatial.grassClearZones = [];
  ctx.spatial.grassClearBoxes = [];
  ctx.spatial.cameraOccluders = [];
  ctx.spatial.cameraOccluderObjects = [];
  ctx.architecture.districtHitTargets = [];
  ctx.water.fishingSpotAnchors = [];
  ctx.vegetation.forestAudioAnchors = [];
  ctx.live.animatedBanners = [];
  districtGitFlagAnchors.clear();
  ctx.ambient.animatedFlames = [];
  ctx.live.animatedCrystals = [];
  ctx.live.animatedRoutineWindmills = [];
  customBladePivots.length = 0;
  ctx.lod.instancedSlotQueues = new Map();
  assetRegistry.clearActiveMixers();
  ctx.core.currentZones = zones;
  ctx.core.currentVillages = villages;
  syncTerrainTerraceCaches(ctx, zones, villages);

  // 1. 광장 → 큰 길(`world-layout.ts`) → 마을 정문
  ctx.roads.roadSegments = [];
  resetInstanceRanges(ctx);
}

function buildNavalStructures(ctx: SceneContext, buckets: InstancedBucketBuilder, parent: Group): void {
  for (const structure of NAVAL_BASE_STRUCTURES) {
    try {
      const release = structure.build(ctx, buckets, parent);
      if (release) (ctx.regions.navalReleases ??= []).push(release);
    } catch (error) {
      console.warn("[the-world] Naval structure build failed", structure, error);
      continue;
    }
    for (const box of structure.footprints ?? []) {
      (ctx.regions.navalFootprints ??= []).push(box);
      const { x0, x1, z0, z1 } = box;
      addGrassClearBox(ctx, (x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) / 2, (z1 - z0) / 2);
    }
    for (const collider of structure.colliders ?? []) ctx.spatial.colliders.push(collider);
    for (const o of structure.occluders ?? []) {
      addCameraOccluder(ctx, o.x, o.z, o.radius, o.height, o.minY, o.kind);
    }
  }
}

/** 광장·랜드마크·다리·마을·구역 구조물을 배칭 빌더에 쌓는다. */
function buildWorldStructures(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { villages, worldEpochGroup, zones } = pass;

  // 3. InstancedBucketBuilder로 모든 정적 건물·마을·구역·자연물 배칭 (오솔길 리본은 가로등 앵커 수집 직후 생성)
  const bucketBuilder = (pass.bucketBuilder = createInstancedBucketBuilder({ rangeSpan: rangeSpanFor(), wood: ctx.materials }));

  buildGrandGuildHall(ctx, bucketBuilder, worldEpochGroup);
  buildPlazaCommons(ctx, bucketBuilder, worldEpochGroup);
  if (NAVAL_BASE_ENABLED) buildNavalStructures(ctx, bucketBuilder, worldEpochGroup);
  buildOuterHilltopLandmarks(ctx, bucketBuilder, worldEpochGroup);
  buildFishingSpotMarkers(ctx, bucketBuilder, worldEpochGroup);
  buildBrookBridgesAndFlora(ctx, bucketBuilder);

  pruneCourtyards(ctx, villages);
  for (const v of villages) {
    buildVillage(ctx, bucketBuilder, worldEpochGroup, v);
  }
  for (const zSpec of zones) {
    if (zSpec.kind === "village" || zSpec.kind === "plaza" || zSpec.kind === "outpost") continue;
    buildZoneStructures(ctx, bucketBuilder, worldEpochGroup, zSpec);
  }
}

/** 배칭 빌더에 쌓인 정적 구조물을 InstancedMesh 묶음으로 올린다. */
function mountInstancedWorld(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { bucketBuilder, worldEpochGroup } = pass;

  const instancedWorldGroup = bucketBuilder.build("meadow-instanced-world");
  mountInstanceRanges(ctx, bucketBuilder.getRanged(), instancedWorldGroup);
  worldEpochGroup.add(instancedWorldGroup);
  freezeStaticObjectTree(instancedWorldGroup);
}

/** 지형 정점 좌표/컬러 갱신, InstancedMesh 구조물/마을/구역 배칭, 풀잎·들꽃 인스탄싱 */
function rebuildWorld(ctx: SceneContext, zones: readonly WorldZoneSpec[], villages: readonly WorldVillageSpec[]): WorldRebuildPass {
  const { districtHitGroup, streetlampAnchors } = ctx.architecture;
  const { selectedHighlightMat, selectedHighlightMesh } = ctx.highlight;
  const pass = { zones, villages } as WorldRebuildPass;
  resetWorldEpoch(ctx, pass);
  addRegionStatics(ctx);
  buildRoadNetwork(ctx, pass);
  paintTerrain(ctx, pass);
  buildWorldStructures(ctx, pass);
  placeRoadsideProps(ctx, pass);
  placeGateWelcomeStones(ctx, pass);
  placeCrossroadSigns(ctx, pass);
  beginScatterTracking(pass);
  placeHillWindmills(ctx, pass);
  placeMeadowGlades(ctx, pass);
  plantRiversideTrees(ctx, pass);
  plantPlazaTrees(ctx, pass);
  plantForestGroves(ctx, pass);
  placePergolas(ctx, pass);
  placeRoadMilestones(ctx, pass);
  placeHeroBoulders(ctx, pass);
  dressRoadsides(ctx, pass);
  placeBrookSteppingStones(ctx, pass);
  placeWildflowerClusters(ctx, pass);
  placeFoothillCrags(ctx, pass);
  placeRuinArches(ctx, pass);
  placeMeadowDressing(ctx, pass);
  placeOuterHayBales(ctx, pass);
  plantPlazaBushes(ctx, pass);
  placePlazaFlowerbeds(ctx, pass);
  placeInnerParkFlora(ctx, pass);
  placeInnerHayBales(ctx, pass);
  mountInstancedWorld(ctx, pass);
  mountFlowerbeds(ctx, pass);
  mountRoadRibbon(ctx, pass);
  collectBrookWarmLights(ctx);
  mountInstancedGlbSlots(ctx, pass);
  // 정적 실린더 카메라 차폐체는 player-controller가 2D 공간 격자(queryCameraOccludersInBox) +
  // 4-위스커 해석적 실린더 교차로 직접 검사하므로, 중복 4-사분면 InstancedMesh 삼각형 레이캐스트 프록시를 생략한다.
  ctx.spatial.staticColliders = [...ctx.spatial.colliders];
  rebuildColliderSpatialIndex(ctx);
  rebuildGrassClearSpatialIndices(ctx);
  rebuildOccluderSpatialIndex(ctx);
  rebuildFauna(ctx, pass);
  resetLiveInstances(ctx);

  // 하이라이트 링 높이 재동기화
  syncHoverVisualTarget(ctx, ctx.highlight.lastHoveredDistrict, ctx.highlight.lastSelectedDistrict);
  applyHighlightMesh(ctx, selectedHighlightMesh, selectedHighlightMat, ctx.highlight.lastSelectedDistrict);

  // 마을 바이옴별 국지 낙화·단풍·눈송이·민들레 파티클 자동 동기화
  syncVillageBiomeParticlesInternal(ctx, villages);
  freezeStaticObjectTree(districtHitGroup);
  ctx.spatial.staticCameraOccluders = [...ctx.spatial.cameraOccluders];
  ctx.spatial.staticCameraOccluderObjects = [...ctx.spatial.cameraOccluderObjects];
  ctx.live.staticAnimatedBanners = [...ctx.live.animatedBanners];
  ctx.architecture.staticStreetlampAnchors = [...streetlampAnchors];
  ctx.lod.lastLodCamX = Number.NaN;
  markSightDirty(ctx);
  return pass;
}

/** 먼 길찾기가 따라갈 큰 길·다리·지역 안 길. */
function navRoads(ctx: SceneContext): NavRoad[] {
  const roads: NavRoad[] = [...WORLD_MAIN_ROADS.map((road) => road.points), ...WORLD_ROAD_LINKS];
  for (const { definition, placement } of ctx.regions.regionField.active) {
    if (NAVAL_BASE_ENABLED && definition.id === "harbor") roads.push(...NAVAL_WALK_ROADS);
    for (const path of definition.paths ?? []) {
      roads.push(path.points.map((point) => ({ x: placement.x + point.x, z: placement.z + point.z })));
    }
  }
  return roads;
}

export function syncZones(ctx: SceneContext, zones: readonly WorldZoneSpec[], villages: readonly WorldVillageSpec[] = []): boolean {
  const { navGrid } = ctx.core;
  const { prevDistrictVisuals } = ctx.architecture;
  const staticZones = zones.filter((z) => z.kind !== "outpost");
  const outpostZones = zones.filter((z) => z.kind === "outpost");
  const zoneSig = staticZones
    .filter((z) => z.kind !== "village")
    .map((z) => `${z.id}:${z.kind}:${z.x}:${z.z}:${z.roofTone}`)
    .join("|");
  // outpost 및 completedObjectiveCount(업적 기념비)는 증분 레이어로 분리해
  // 목표 생성·완료 시 전체 월드 리빌드를 건너뛴다.
  // 사령관 추가/삭제, 구역 변경, 티어 변화, 바이옴·랜드마크·루틴 변화는 그대로 정적 시그니처에 남아 즉시 리빌드한다.
  const villageSig = villages
    .map(
      (v) =>
        `${v.id}:${v.label}:${v.x}:${v.z}:${v.radius}:${v.tone}:${v.biome}:${v.landmark ?? "default"}:${v.emblem ?? "star"}:${v.overallTier}:${(v.routineTotalCount ?? v.routineCount) > 0 ? 1 : 0}[`
        + v.districts.map((d) => `${d.id}:${d.tier}:${d.styleVariant ?? 0}:${d.x}:${d.z}:${d.radius}`).join(",")
        + "]",
    )
    .join("|");
  const sig = `${zoneSig}||${villageSig}`;
  let rebuilt: WorldRebuildPass | null = null;
  if (sig !== ctx.core.currentSignature) {
    // 기존 구역 중 Tier 상승 또는 건축 양식 변경이 발생한 지점에 황금 별빛 축하 파티클 발사
    const celebrationTargets: { x: number; z: number; radius: number }[] = [];
    if (prevDistrictVisuals.size > 0) {
      for (let vi = 0; vi < villages.length; vi += 1) {
        const ds = villages[vi]!.districts;
        for (let di = 0; di < ds.length; di += 1) {
          const d = ds[di]!;
          const prev = prevDistrictVisuals.get(d.id);
          const nextStyle = d.styleVariant ?? 0;
          if (prev && (d.tier > prev.tier || (d.tier >= 1 && nextStyle !== prev.style))) {
            celebrationTargets.push({ x: d.x, z: d.z, radius: d.radius });
          }
        }
      }
    }
    prevDistrictVisuals.clear();
    for (let vi = 0; vi < villages.length; vi += 1) {
      const ds = villages[vi]!.districts;
      for (let di = 0; di < ds.length; di += 1) {
        const d = ds[di]!;
        prevDistrictVisuals.set(d.id, { tier: d.tier, style: d.styleVariant ?? 0 });
      }
    }

    ctx.core.currentSignature = sig;
    rebuilt = rebuildWorld(ctx, staticZones, villages);
    navGrid.bake(ctx.spatial.staticColliders, (x, z) => isGroundBlocked(ctx, x, z), (x, z) => isOnDeck(ctx, x, z), WORLD_PLAY_RADIUS, navRoads(ctx));

    for (let ci = 0; ci < celebrationTargets.length; ci += 1) {
      const ct = celebrationTargets[ci]!;
      triggerDistrictCelebration(ctx, ct.x, getTerrainBaseHeight(ctx, ct.x, ct.z), ct.z, ct.radius);
    }
  }

  ctx.core.currentZones = zones;
  ctx.core.currentVillages = villages;
  syncTerrainTerraceCaches(ctx, zones, villages);
  const staticRebuilt = rebuilt !== null;
  if (rebuilt) startReplanting(ctx, rebuilt);
  const outpostsChanged = syncOutposts(ctx, outpostZones, villages, staticRebuilt);
  const trophiesChanged = syncVillageTrophies(ctx, villages, staticRebuilt);
  if (staticRebuilt || outpostsChanged || trophiesChanged) {
    rebuildMergedDynamicState(ctx);
  }
  // 작업/질문/경보 상태는 지형·건물 리빌드 없이 경량 비콘 & 에미터만 즉시 갱신한다.
  syncLiveVillageStates(ctx, villages);
  return staticRebuilt || outpostsChanged || trophiesChanged;
}
