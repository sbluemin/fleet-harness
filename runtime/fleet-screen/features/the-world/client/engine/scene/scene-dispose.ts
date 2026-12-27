/** 씬 자원 해제 순서. */

import { disposeObjectTree } from "../instanced-buckets.js";
import { NAVAL_BASE_ENABLED } from "../regions/naval-base/layout.js";
import { releaseNavalStructures } from "./scene-regions.js";
import type { SceneContext } from "./scene-context.js";
import { disposeOutpostEntry, disposeVillageTrophyEntry } from "./scene-dynamic-layers.js";
import { disposeFauna } from "./scene-fauna.js";
import { disposeFarTreeModels } from "./scene-far-trees.js";
import { disposeFoliageLayer } from "./scene-foliage-tiles.js";
import { disposeCanvasTexture } from "./scene-math.js";
import { clearPropBatches } from "./scene-prop-batches.js";
import { pruneCourtyards } from "./scene-architecture.js";
import { disposeRoadRibbon } from "./scene-roads.js";
import { clearSightEntries } from "./scene-sight-culling.js";
import { disposeDynamicSignResources } from "./scene-signage.js";

export function disposeScene(ctx: SceneContext): void {
  const { assetRegistry, dynamicOutpostGroup, dynamicTrophyGroup, dynamicWorldGroup, root, scene, textures } = ctx.core;
  const {
    emberGlowTex, matFlameCoal, matFlameCore, matFlameOuter, matWaterTile, sharedMaterials, smokePuffTex,
  } = ctx.materials;
  const {
    botArmGeo, compassGeo, directionPlaqueGeo, districtHitGeo, fallbackStoneGatePlaqueGeo, fishingPlaqueGeo,
    fountainGeo, roundtableWoodGeo, signHardwareGeo, signPlaqueGeo, signPostGeo, stoneGateBannerGeo,
    stoneGatePlaqueGeo, topArmGeo, woodGateBannerGeo, woodGatePlaqueGeo,
  } = ctx.signage;
  const { terrainMat, terrainTiles } = ctx.terrain;
  const { roadDepthPrepassMat, roadRibbonMat } = ctx.roads;
  const { brookGeo, brookMat, dockIceHoleRidgeGeo, dockIceHoleRimGeo, dockIceHoleWaterGeo } = ctx.water;
  const {
    pondBottleCorkGeo, pondBottleGeo, pondFishBodyGeo, pondFishTailGeo, pondJellyBellGeo, pondJellyTendrilGeo,
    pondRippleGeo, pondShellGeo, pondWaterGeo, pondWaterMat,
  } = ctx.pond;
  const {
    flowerTiles, flowerHeadGeo, flowerMat, grassBladeGeo, grassTiles, grassMat, horizonCanopyGeo,
    horizonCanopyInst, horizonConiferGeo, horizonConiferInst, horizonTrunkGeo, horizonTrunkInst,
  } = ctx.vegetation;
  const {
    flowerbedBlossomSakuraGeo, flowerbedBlossomStdGeo, flowerbedCurbGeo, flowerbedFoliageGeo, flowerbedPlacements,
    flowerbedSoilGeo,
  } = ctx.flowerbeds;
  const { districtHitGroup } = ctx.architecture;
  const {
    bellBodyGeo, bellClapperGeo, bellRimGeo, bellRopeGeo, bellTasselGeo, bladeHubGeo, bladeRibGeo, bladeSailGeo,
    bladeSparGeo, mailboxEnvelopeGeo, mailboxSealGeo, mailboxSignalGeo, mailboxSparkGeo, questAlertGeo,
  } = ctx.plaza;
  const { lighthouseBeamGeo, matLighthouseBeam } = ctx.landmarks;
  const { hiddenStaticPropMatrices, outpostEntries, villageTrophyEntries } = ctx.dynamicLayers;
  const {
    activeSmokeInst, bannerInstGeo, bannerInstanced, crystalInst, crystalRingInst, dispatchHaloInst,
    dispatchPennantGeo, dispatchPennantInst, dispatchPoleGeo, dispatchPoleInst, gitPulseFinialInst,
    gitPulsePennantInst, gitPulsePoleInst, holoRingGeo, holoRingInst, holoTableBaseGeo, holoTableInst, matHoloRing,
    notePinGeo, notePinInst, routineAttentionInst, routineGroundAuraInst, routineLanternGlowInst, routineRotorGeo,
    routineRotorInst, statusBeaconInst, statusRingInst,
  } = ctx.live;
  const { highlightGeo, hoverAuraGeo, hoverHighlightMat, selectedHighlightMat } = ctx.highlight;
  const {
    biomeParticleGeo, biomeParticleInst, biomePetalTex, cloudInst, fireflyGeo, fireflyInstanced, fireflyMat,
    flameCoalGeo, flameCoalInst, flameCoreGeo, flameCoreInst, flameEmberGeo, flameEmberInst, flameOuterGeo,
    flameOuterInst, smokeGeo, smokeInstanced, upgradeRingGeo, upgradeRingMat, upgradeSparkGeo, upgradeSparkInst,
    upgradeSparkMat,
  } = ctx.ambient;
  const {
    birdBodyGeo, birdWingGeo, butterflyLayers, duckBeakGeo, duckBodyGeo, duckEyeGeo, duckHeadGeo, duckWingGeo,
    ecosystemButterflyGroup, ecosystemKoiGroup, koiLayers,
  } = ctx.wildlife;
  const {
    customizerClearableObjects, customizerGlbClearGroups, customizerHiddenGlbMatrices, customizerHiddenObjects,
  } = ctx.customizer;
  const { regionStages } = ctx.regions;
  const { lodInstancedMeshes } = ctx.lod;
  ctx.core.disposed = true;
  regionStages.dispose();
  disposeFauna(ctx);
  clearPropBatches(ctx);
  clearSightEntries(ctx);
  for (const entry of outpostEntries.values()) {
    disposeOutpostEntry(ctx, entry);
  }
  outpostEntries.clear();
  for (const entry of villageTrophyEntries.values()) {
    disposeVillageTrophyEntry(ctx, entry);
  }
  villageTrophyEntries.clear();
  hiddenStaticPropMatrices.clear();
  customizerGlbClearGroups.length = 0;
  customizerHiddenGlbMatrices.clear();
  customizerClearableObjects.length = 0;
  customizerHiddenObjects.clear();
  flowerbedPlacements.length = 0;
  flowerbedCurbGeo.dispose();
  flowerbedSoilGeo.dispose();
  flowerbedFoliageGeo.dispose();
  flowerbedBlossomStdGeo.dispose();
  flowerbedBlossomSakuraGeo.dispose();
  disposeDynamicSignResources(ctx);
  disposeObjectTree(dynamicOutpostGroup);
  disposeObjectTree(dynamicTrophyGroup);
  disposeObjectTree(dynamicWorldGroup);
  if (NAVAL_BASE_ENABLED) releaseNavalStructures(ctx);
  disposeObjectTree(ecosystemButterflyGroup);
  disposeObjectTree(ecosystemKoiGroup);
  districtHitGroup.clear();
  ctx.architecture.districtHitTargets.length = 0;
  ctx.spatial.cameraOccluderObjects.length = 0;
  ctx.water.fishingSpotAnchors.length = 0;
  butterflyLayers.length = 0;
  koiLayers.length = 0;
  assetRegistry.dispose();
  textures.dispose();
  cloudInst.dispose();
  bannerInstanced.dispose();
  bannerInstGeo.dispose();
  flameOuterInst.dispose();
  flameCoreInst.dispose();
  flameCoalInst.dispose();
  flameEmberInst.dispose();
  flameOuterGeo.dispose();
  flameCoreGeo.dispose();
  flameCoalGeo.dispose();
  flameEmberGeo.dispose();
  disposeCanvasTexture(emberGlowTex);
  matFlameOuter.dispose();
  matFlameCore.dispose();
  matFlameCoal.dispose();
  crystalInst.dispose();
  crystalRingInst.dispose();
  routineRotorInst.dispose();
  routineRotorGeo.dispose();
  routineLanternGlowInst.dispose();
  routineGroundAuraInst.dispose();
  routineAttentionInst.dispose();
  statusBeaconInst.dispose();
  statusRingInst.dispose();
  dispatchPoleInst.dispose();
  dispatchPennantInst.dispose();
  dispatchHaloInst.dispose();
  gitPulsePoleInst.dispose();
  gitPulseFinialInst.dispose();
  gitPulsePennantInst.dispose();
  dispatchPoleGeo.dispose();
  dispatchPennantGeo.dispose();
  notePinInst.dispose();
  notePinGeo.dispose();
  holoTableInst.dispose();
  holoRingInst.dispose();
  activeSmokeInst.dispose();
  holoTableBaseGeo.dispose();
  holoRingGeo.dispose();
  matHoloRing.dispose();
  bladeHubGeo.dispose();
  bladeSparGeo.dispose();
  bladeSailGeo.dispose();
  bladeRibGeo.dispose();
  bellBodyGeo.dispose();
  bellRimGeo.dispose();
  bellClapperGeo.dispose();
  bellRopeGeo.dispose();
  bellTasselGeo.dispose();
  questAlertGeo.dispose();
  mailboxSignalGeo.dispose();
  mailboxEnvelopeGeo.dispose();
  mailboxSealGeo.dispose();
  mailboxSparkGeo.dispose();
  pondFishBodyGeo.dispose();
  pondFishTailGeo.dispose();
  pondJellyBellGeo.dispose();
  pondJellyTendrilGeo.dispose();
  pondShellGeo.dispose();
  pondBottleGeo.dispose();
  pondBottleCorkGeo.dispose();
  pondRippleGeo.dispose();
  duckBodyGeo.dispose();
  duckHeadGeo.dispose();
  duckBeakGeo.dispose();
  duckWingGeo.dispose();
  duckEyeGeo.dispose();
  dockIceHoleWaterGeo.dispose();
  dockIceHoleRimGeo.dispose();
  dockIceHoleRidgeGeo.dispose();
  ctx.water.lilypadGroup = null;
  ctx.water.iceHoleGroup = null;
  birdBodyGeo.dispose();
  birdWingGeo.dispose();
  biomeParticleInst.dispose();
  biomeParticleGeo.dispose();
  disposeCanvasTexture(biomePetalTex);
  horizonTrunkInst.dispose();
  horizonTrunkGeo.dispose();
  horizonCanopyInst.dispose();
  horizonCanopyGeo.dispose();
  horizonConiferInst.dispose();
  horizonConiferGeo.dispose();
  lighthouseBeamGeo.dispose();
  matLighthouseBeam.dispose();
  pondWaterGeo.dispose();
  pondWaterMat.dispose();
  smokeInstanced.dispose();
  smokeGeo.dispose();
  disposeCanvasTexture(smokePuffTex);
  upgradeSparkInst.dispose();
  upgradeSparkGeo.dispose();
  upgradeSparkMat.dispose();
  upgradeRingGeo.dispose();
  upgradeRingMat.dispose();
  signPlaqueGeo.dispose();
  stoneGatePlaqueGeo.dispose();
  woodGatePlaqueGeo.dispose();
  fallbackStoneGatePlaqueGeo.dispose();
  woodGateBannerGeo.dispose();
  stoneGateBannerGeo.dispose();
  directionPlaqueGeo.dispose();
  fishingPlaqueGeo.dispose();
  signPostGeo.dispose();
  signHardwareGeo.dispose();
  topArmGeo.dispose();
  botArmGeo.dispose();
  roundtableWoodGeo.dispose();
  compassGeo.dispose();
  fountainGeo.dispose();
  districtHitGeo.dispose();
  hoverAuraGeo.dispose();
  highlightGeo.dispose();
  hoverHighlightMat.dispose();
  selectedHighlightMat.dispose();
  terrainTiles.dispose();
  terrainMat.dispose();
  brookGeo.dispose();
  brookMat.dispose();
  disposeRoadRibbon(ctx);
  pruneCourtyards(ctx, []);
  roadDepthPrepassMat.dispose();
  roadRibbonMat.dispose();
  matWaterTile.dispose();
  ctx.vegetation.replanting.cancel();
  disposeFoliageLayer(grassTiles);
  // 이동 반경이 중심 초원보다 클 때만 만든다.
  if (ctx.range.farTreeModels) disposeFarTreeModels(ctx.range.farTreeModels);
  grassBladeGeo.dispose();
  grassMat.dispose();
  disposeFoliageLayer(flowerTiles);
  flowerHeadGeo.dispose();
  flowerMat.dispose();
  lodInstancedMeshes.length = 0;
  fireflyInstanced.dispose();
  fireflyGeo.dispose();
  fireflyMat.dispose();
  for (const mat of sharedMaterials) mat.dispose();
  sharedMaterials.length = 0;
  scene.remove(root);
}
