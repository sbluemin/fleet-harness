import type { Intersection, Object3D, Scene } from "three";

import { distanceToBrookEdge } from "./brook-geometry.js";
import { getUnitGeometries } from "./instanced-buckets.js";
import {
  initAmbientState,
  setupBiomeParticles,
  setupCelebrationFx,
  setupChimneySmoke,
  setupFireflies,
  setupFlames,
  setWeather,
  syncVillageBiomeParticlesInternal,
} from "./scene/scene-ambient.js";
import { initArchitectureState, raycastDistrict, setupDistrictHitGroup } from "./scene/scene-architecture.js";
import { createSceneContext, initCoreState, mountSceneRoot, setupSceneRoot } from "./scene/scene-context.js";
import { initCustomizerState, setCustomizerFoliageClearance } from "./scene/scene-customizer-clearance.js";
import { disposeScene } from "./scene/scene-dispose.js";
import { initDynamicLayersState } from "./scene/scene-dynamic-layers.js";
import { createVillageField } from "./scene/village-field.js";
import { initFaunaState, setupFauna } from "./scene/scene-fauna.js";
import { createFarTreeModels } from "./scene/scene-far-trees.js";
import { initFlowerbedsState, setupFlowerbeds } from "./scene/scene-flowerbeds.js";
import {
  initHighlightState,
  setDistrictHighlight,
  setHoveredDistrict,
  setupDistrictHighlight,
} from "./scene/scene-highlight.js";
import { setupLighthouseBeam } from "./scene/scene-landmarks.js";
import {
  initLiveState,
  setDispatchFlags,
  setDistrictNotePins,
  setupBanners,
  setupLiveStatusFx,
} from "./scene/scene-live-status.js";
import { initRangeState, rangeSpanFor } from "./scene/scene-instance-range.js";
import { initLodState, prewarmVillageSlots } from "./scene/scene-lod.js";
import { initMaterialsState, setupMaterials } from "./scene/scene-materials.js";
import {
  initPlazaState,
  ringParadeBell,
  setMailboxUnread,
  setQuestBoardAlert,
  setupGuildWindmillBlades,
  setupPlazaFixtures,
} from "./scene/scene-plaza.js";
import { initPondState, setupPondLife, setupPondWater, syncPondFish } from "./scene/scene-pond.js";
import { syncZones } from "./scene/scene-rebuild.js";
import { initPropBatchesState, setupPropBatches } from "./scene/scene-prop-batches.js";
import { initSightCullingState, setupSightCulling } from "./scene/scene-sight-culling.js";
import { initRegionsState, setupRegionStages } from "./scene/scene-regions.js";
import { initRoadsState, setupRoadMaterials } from "./scene/scene-roads.js";
import { initSignageState, setupSignage } from "./scene/scene-signage.js";
import { initSpatialState, queryCameraOccludersInBox } from "./scene/scene-spatial.js";
import {
  getGroundHeight,
  getSurfaceMaterial,
  getSurfaceType,
  getWaterLevel,
  initTerrainState,
  isOnDeck,
  isWalkable,
  resolveMovement,
  setupTerrainMesh,
} from "./scene/scene-terrain.js";
import type { MeadowSceneHandle } from "./scene/scene-types.js";
import { updateScene } from "./scene/scene-update.js";
import {
  getNearestForestDist,
  initVegetationState,
  plantHorizonForest,
  setFoliageSightFade,
  setupGladeRock,
  setupGrassAndFlowers,
  setupHorizonForest,
} from "./scene/scene-vegetation.js";
import { initWaterState, setupBrookWater, setupIceHoles } from "./scene/scene-water.js";
import { initWildlifeState, setupButterfliesAndKoi, setupDucksAndBirds } from "./scene/scene-wildlife.js";

export {
  PARADE_BELL_POS,
  MAILBOX_POS,
  STARLIGHT_POND_POS,
  type VillageBiomeParticleTarget,
  type CircleCollider,
  type MeadowSurfaceType,
  type MeadowFootstepSurface,
  type CameraOccluder,
  type FishingSpotAnchor,
  type LiveWorkshopFxKind,
  type LiveWorkshopEmitter,
  type StreetlampPoleAnchor,
  type MeadowSceneHandle,
} from "./scene/scene-types.js";
export {
  type EffectiveVillageTheme,
  resolveEffectiveVillageTheme,
} from "./scene/scene-village-theme.js";

/**
 * 넓게 펼쳐진 초원 마을(Meadow Village) + 심시티 스타일 사령관별 마을(Village) & Theater 구역(District) 3D 씬.
 *
 * - 지형·이동 반경·산맥 크기는 `world-scale.ts`, 큰 길과 마을 자리는 `world-layout.ts`가 정한다.
 * - 정적 자연물(나무·덤불·울타리·다리·가로등·벤치·접지 AO)과 마을/구역 건축물(Tier 0~5)을
 *   `instanced-buckets.ts`로 배칭해 수십~수백 구역에서도 draw call을 낮게 유지하고 GPU 누수를 0으로 억제한다.
 * - 심시티 구역 호버/선택용 공유 셰이더 하이라이트 링 2개만 상주시켜 `setDistrictHighlight`로 즉시 이동한다.
 */
export function createMeadowScene(
  scene: Scene,
  options?: {
    readonly initialView?: () => { readonly x: number; readonly y: number; readonly z: number };
    readonly onAssetMounted?: (object: Object3D) => void;
    readonly compileObject?: (object: Object3D) => Promise<void>;
    readonly isBootReady?: () => boolean;
    readonly isReducedMotion?: () => boolean;
  },
): MeadowSceneHandle {
  const ctx = createSceneContext(scene, options);
  initCoreState(ctx);
  initMaterialsState(ctx);
  initSignageState(ctx);
  initTerrainState(ctx);
  initSpatialState(ctx);
  initRoadsState(ctx);
  initWaterState(ctx);
  initPondState(ctx);
  initVegetationState(ctx);
  initFlowerbedsState(ctx);
  initArchitectureState(ctx);
  initPlazaState(ctx);
  initDynamicLayersState(ctx);
  initPropBatchesState(ctx);
  initSightCullingState(ctx);
  initLiveState(ctx);
  initHighlightState(ctx);
  initAmbientState(ctx);
  initWildlifeState(ctx);
  initFaunaState(ctx);
  initCustomizerState(ctx);
  initRegionsState(ctx);
  initLodState(ctx);
  initRangeState(ctx);

  // 호출 순서가 곧 three 객체 생성 순서다(같은 깊이 정렬에 material.id·object.id가 쓰인다).
  setupSceneRoot(ctx);
  setupMaterials(ctx);
  setupSignage(ctx);
  setupTerrainMesh(ctx);
  setupBrookWater(ctx);
  setupRoadMaterials(ctx);
  ctx.core.unitGeos = getUnitGeometries();
  setupGuildWindmillBlades(ctx);
  setupChimneySmoke(ctx);
  setupCelebrationFx(ctx);
  setupBanners(ctx);
  setupFlames(ctx);
  setupLiveStatusFx(ctx);
  setupButterfliesAndKoi(ctx);
  setupPlazaFixtures(ctx);
  setupPondLife(ctx);
  setupDucksAndBirds(ctx);
  setupFauna(ctx);
  setupBiomeParticles(ctx);
  setupDistrictHighlight(ctx);
  setupGrassAndFlowers(ctx);
  setupFireflies(ctx);
  setupDistrictHitGroup(ctx);
  setupIceHoles(ctx);
  setupHorizonForest(ctx);
  setupLighthouseBeam(ctx);
  setupPondWater(ctx);
  plantHorizonForest(ctx);
  setupFlowerbeds(ctx);
  setupGladeRock(ctx);
  setupRegionStages(ctx);
  setupPropBatches(ctx);
  setupSightCulling(ctx);
  const groundHits: Intersection[] = [];
  mountSceneRoot(ctx);
  if (rangeSpanFor() !== undefined) ctx.range.farTreeModels = createFarTreeModels(ctx);

  return {
    village: createVillageField(ctx),
    group: ctx.core.root,
    nightEffects: [ctx.ambient.fireflyInstanced, ctx.landmarks.lighthouseBeamPivot, ctx.core.dynamicTrophyGroup],
    streetlampAnchors: ctx.architecture.streetlampAnchors,
    streetlampPoles: ctx.architecture.streetlampPoles,
    lampGroundAnchors: ctx.architecture.lampGroundAnchors,
    campfireGroundAnchors: ctx.architecture.campfireGroundAnchors,
    windowGroundAnchors: ctx.architecture.windowGroundAnchors,
    syncZones(zones, villages) {
      // 처음 마을로 바로 가는지도 이때 정해진다. 원점부터 세분하지 않고 입장할 곳의 지형을 준비한다.
      if (!ctx.core.currentSignature && options?.initialView) {
        const { x, y, z } = options.initialView();
        ctx.terrain.terrainTiles.update(x, y, z);
      }
      // 같은 지형에 구역 측정값만 뒤늦게 도착해도 가구 검사에는 최신 명단을 쓴다.
      ctx.fauna.villages = villages ?? [];
      return syncZones(ctx, zones, villages);
    },
    setDistrictHighlight: (hovered, selected) => setDistrictHighlight(ctx, hovered, selected),
    setHoveredDistrict: (theaterIdOrDistrictId) => setHoveredDistrict(ctx, theaterIdOrDistrictId),
    getDistrictHitGroup() {
      return ctx.architecture.districtHitGroup;
    },
    getDistrictHitTargets() {
      return ctx.architecture.districtHitTargets;
    },
    raycastDistrict: (raycaster) => raycastDistrict(ctx, raycaster),
    getCameraOccluderObjects() {
      return ctx.spatial.cameraOccluderObjects;
    },
    getFishingSpotAnchors() {
      return ctx.water.fishingSpotAnchors;
    },
    setQuestBoardAlert: (urgentCount) => setQuestBoardAlert(ctx, urgentCount),
    setDispatchFlags: (flags) => setDispatchFlags(ctx, flags),
    setWeather: (mode, immediate) => setWeather(ctx, mode, immediate),
    setDistrictNotePins: (pins) => setDistrictNotePins(ctx, pins),
    isOnBridge(x, z) {
      return isOnDeck(ctx, x, z);
    },
    getSurfaceType: (x, z) => getSurfaceType(ctx, x, z),
    getSurfaceMaterial: (x, z) => getSurfaceMaterial(ctx, x, z),
    getCameraOccluders() {
      return ctx.spatial.cameraOccluders;
    },
    queryCameraOccludersInBox: (minX, minZ, maxX, maxZ, out) => queryCameraOccludersInBox(ctx, minX, minZ, maxX, maxZ, out),
    getLiveWorkshopEmitters() {
      return ctx.live.liveWorkshopEmitters;
    },
    getNearestBrookDist(x, z) {
      return distanceToBrookEdge(x, z);
    },
    getNearestForestDist: (x, z) => getNearestForestDist(ctx, x, z),
    ringParadeBell: () => ringParadeBell(ctx),
    setMailboxUnread: (hasUnread) => setMailboxUnread(ctx, hasUnread),
    setGraphicsQuality(quality) {
      ctx.core.currentGraphicsQuality = quality;
    },
    getActiveSmokeCount() {
      return ctx.ambient.smokeInstanced.count + ctx.live.activeSmokeInst.count;
    },
    syncPondFish: (speciesIds) => syncPondFish(ctx, speciesIds),
    syncVillageBiomeParticles(villages) {
      syncVillageBiomeParticlesInternal(ctx, villages);
    },
    raycastGround(raycaster) {
      groundHits.length = 0;
      ctx.terrain.terrainTiles.raycast(raycaster, groundHits);
      ctx.regions.regionStages.raycastGround(raycaster, groundHits);
      let first: Intersection | undefined;
      for (const hit of groundHits) {
        if (!first || hit.distance < first.distance) first = hit;
      }
      return first?.point ?? null;
    },
    getGroundHeight: (x, z) => getGroundHeight(ctx, x, z),
    getWaterLevel: (x, z) => getWaterLevel(ctx, x, z),
    getRegionAt: (x, z) => ctx.regions.regionField.regionAt(x, z),
    getAssetRegistry: () => ctx.core.assetRegistry,
    getVillageTrophyStatuePos(villageId) {
      return ctx.dynamicLayers.villageTrophyEntries.get(villageId)?.statuePos ?? null;
    },
    isWalkable: (x, z, actorRadius) => isWalkable(ctx, x, z, actorRadius),
    getNavGrid() {
      return ctx.core.navGrid;
    },
    resolveMovement: (curX, curZ, nextX, nextZ, actorRadius) => resolveMovement(ctx, curX, curZ, nextX, nextZ, actorRadius),
    update: (dt, elapsed, nightFactor, sunDir, cameraQuat, getActorPosition, cameraPos, flightAlt, player) => updateScene(ctx, dt, elapsed, nightFactor, sunDir, cameraQuat, getActorPosition, cameraPos, flightAlt, player),
    setCustomizerFoliageClearance: (active, subjectX, subjectZ, camX, camZ) => setCustomizerFoliageClearance(ctx, active, subjectX, subjectZ, camX, camZ),
    setFoliageSightFade: (cam, targetA, targetB) => setFoliageSightFade(ctx, cam, targetA, targetB),
    getPlacedModelSamples() {
      return ctx.lod.lastPlacedModelSamples;
    },
    getGitPulseFlagSummary() {
      return {
        activeDistricts: ctx.live.activeGitPulseDistrictCount,
        pennantCount: ctx.live.activeGitPulsePennants.length,
      };
    },
    notifyBootReady() {
      ctx.core.assetRegistry.notifyBootReady();
    },
    async waitForInitialBuildings(onProgress, timeoutMs) {
      await ctx.core.assetRegistry.waitForInitialAssets(onProgress, timeoutMs);
      void prewarmVillageSlots(ctx);
    },
    dispose: () => disposeScene(ctx),
  };
}
