/** 매 프레임 갱신 순서. */

import type { Quaternion, Vector3 } from "three";

import {
  updateAtmosphereColors,
  updateBiomeParticles,
  updateCelebrationFx,
  updateChimneySmoke,
  updateFireflies,
  updateFlames,
  updateSmokeTint,
  updateWeatherStrength,
} from "./scene-ambient.js";
import type { SceneContext } from "./scene-context.js";
import { stepDynamicLayerAnimations } from "./scene-dynamic-layers.js";
import { updateFauna } from "./scene-fauna.js";
import { updateDistrictHighlight } from "./scene-highlight.js";
import { updateLighthouseBeam } from "./scene-landmarks.js";
import {
  updateActiveChimneySmoke,
  updateBanners,
  updateCrystals,
  updateDispatchFlags,
  updateGitPulsePennants,
  updateHoloTables,
  updateNotePins,
  updateRoutineWindmills,
  updateStatusBeacons,
} from "./scene-live-status.js";
import { applySceneLod } from "./scene-lod.js";
import { updateMailbox, updateParadeBell, updateQuestAlert } from "./scene-plaza.js";
import { updatePondFish, updatePondWater } from "./scene-pond.js";
import { updatePropBatches } from "./scene-prop-batches.js";
import type { RegionFrame } from "../regions/region-contract.js";
import { updateRegionStages } from "./scene-regions.js";
import { updateRoadRibbon } from "./scene-roads.js";
import { updateTerrainTiles, updateTerrainTint } from "./scene-terrain.js";
import { updateHorizonTint, updateReplanting } from "./scene-vegetation.js";
import { updateBrookWater } from "./scene-water.js";
import { updateButterfliesAndKoi, updateDuckFamily, updateSkyBirds } from "./scene-wildlife.js";

/** update() 한 프레임의 입력과, 앞 구간이 계산해 뒤 구간이 이어 쓰는 값. */
export interface SceneFrame {
  dt: number;
  elapsed: number;
  nightFactor: number;
  sunDir: Vector3;
  cameraQuat: Quaternion | undefined;
  getActorPosition: ((actorId: string) => { readonly x: number; readonly z: number } | null) | undefined;
  cameraPos: Vector3 | undefined;
  flightAlt: number;
  player: RegionFrame["player"];
  sunsetWeight: number;
  isEcoQuality: boolean;
}

export function updateScene(
  ctx: SceneContext,
  dt: number,
  elapsed: number,
  nightFactor: number,
  sunDir: Vector3,
  cameraQuat?: Quaternion,
  getActorPosition?: (actorId: string) => { readonly x: number; readonly z: number } | null,
  cameraPos?: Vector3,
  flightAlt: number = 0,
  player?: RegionFrame["player"],
): void {
  const { assetRegistry, meadowNightUniform, sceneFrame, windTimeUniform } = ctx.core;
  const { contactShadowMat, matLanternGlass, matWaterTile, matWindow } = ctx.materials;
  const { customBladePivots } = ctx.architecture;
  const { windmillBlades } = ctx.plaza;
  const { villageTrophyEntries } = ctx.dynamicLayers;
  const frame = sceneFrame;
  frame.dt = dt;
  frame.elapsed = elapsed;
  frame.nightFactor = nightFactor;
  frame.sunDir = sunDir;
  frame.cameraQuat = cameraQuat;
  frame.getActorPosition = getActorPosition;
  frame.cameraPos = cameraPos;
  frame.flightAlt = flightAlt;
  frame.player = player;
  windTimeUniform.value = elapsed;
  meadowNightUniform.value = nightFactor;
  updateReplanting(ctx);
  if (cameraPos) {
    applySceneLod(ctx, cameraPos.x, cameraPos.z, flightAlt);
  }
  updateTerrainTiles(ctx, frame);
  updateWeatherStrength(ctx, frame);
  updateRegionStages(ctx, frame);
  updateTerrainTint(ctx, frame);
  updateAtmosphereColors(ctx, frame);
  updateHorizonTint(ctx, frame);
  updateSmokeTint(ctx, frame);
  updatePondWater(ctx, frame);
  updateLighthouseBeam(ctx, frame);
  contactShadowMat.opacity = 0.94 - nightFactor * 0.26;
  if (windmillBlades.visible) {
    windmillBlades.rotation.z = -elapsed * 0.95;
  }
  for (const pivot of customBladePivots) {
    pivot.rotation.z = -elapsed * 0.95;
  }
  assetRegistry.update(dt);
  assetRegistry.setNightFactor(nightFactor);
  assetRegistry.setSnowFactor(ctx.core.snowStrength);
  for (const entry of villageTrophyEntries.values()) {
    entry.lanternArch?.update(elapsed, nightFactor, ctx.core.snowStrength, ctx.core.rainStrength, ctx.core.currentWeather);
    entry.statueOrnament?.update(elapsed, nightFactor, ctx.core.snowStrength);
  }
  updateDistrictHighlight(ctx, frame);
  updateFlames(ctx, frame);

  // 증분 캠프·업적 기념비 등장/퇴장 연출 진행
  stepDynamicLayerAnimations(ctx, dt);
  updatePropBatches(ctx);
  updateBanners(ctx, frame);
  updateGitPulsePennants(ctx, frame);
  updateCrystals(ctx, frame);
  updateRoutineWindmills(ctx, frame);
  updateStatusBeacons(ctx, frame);
  updateDispatchFlags(ctx, frame);
  updateNotePins(ctx, frame);
  updateHoloTables(ctx, frame);
  updateActiveChimneySmoke(ctx, frame);
  updateButterfliesAndKoi(ctx, frame);
  updateQuestAlert(ctx, frame);
  updateParadeBell(ctx, frame);
  updateMailbox(ctx, frame);
  updatePondFish(ctx, frame);
  updateDuckFamily(ctx, frame);
  updateSkyBirds(ctx, frame);
  updateFauna(ctx, frame);
  updateBiomeParticles(ctx, frame);
  updateChimneySmoke(ctx, frame);
  updateCelebrationFx(ctx, frame);

  matWindow.emissiveIntensity = 0.12 + nightFactor * 1.45;
  matLanternGlass.emissiveIntensity = 0.18 + nightFactor * 1.85;
  updateBrookWater(ctx, frame);
  updateRoadRibbon(ctx, frame);

  matWaterTile.uniforms["uTime"]!.value = elapsed;
  matWaterTile.uniforms["uNight"]!.value = nightFactor;
  updateFireflies(ctx, frame);
}
