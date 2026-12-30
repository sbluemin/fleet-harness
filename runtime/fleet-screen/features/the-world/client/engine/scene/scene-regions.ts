/** engine/regions/에 등록된 지역을 지형·길·충돌체·원근 단계 그림에 잇는다. */

import { Color, Vector3 } from "three";

import type { NavalFootprint } from "../regions/naval-base/structures.js";
import type { RegionStageContext } from "../regions/region-contract.js";
import type { ActiveRegion, RegionField } from "../regions/region-field.js";
import { createRegionStages, type RegionStages } from "../regions/region-stages.js";
import type { SceneContext } from "./scene-context.js";
import { hash2 } from "./scene-math.js";
import { getGroundHeight, getTerrainBaseHeight } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";

export interface RegionsState {
  regionField: RegionField;
  regionTintScratch: Color;
  regionStages: RegionStages;
  navalFootprints?: NavalFootprint[];
  navalReleases?: (() => void)[];
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initRegionsState(ctx: SceneContext): void {
  ctx.regions.regionTintScratch = new Color();
}

/** 켜진 지역의 충돌체·차폐·등불·길을 월드 좌표로 옮겨 정적 목록에 더한다. */
export function addRegionStatics(ctx: SceneContext): void {
  const { streetlampAnchors } = ctx.architecture;
  const { regionField } = ctx.regions;
  for (const { definition, placement } of regionField.active) {
    for (const c of definition.colliders ?? []) ctx.spatial.colliders.push({ x: placement.x + c.x, z: placement.z + c.z, r: c.r });
    for (const o of definition.occluders ?? []) {
      const x = placement.x + o.x;
      const z = placement.z + o.z;
      ctx.spatial.cameraOccluders.push({ ...o, x, z, baseY: getTerrainBaseHeight(ctx, x, z) });
    }
    for (const lamp of definition.lamps ?? []) {
      const x = placement.x + lamp.x;
      const z = placement.z + lamp.z;
      streetlampAnchors.push(new Vector3(x, getGroundHeight(ctx, x, z) + 0.18, z));
    }
    for (const path of definition.paths ?? []) {
      const tint = path.color === undefined ? undefined : { color: new Color(path.color), placement };
      for (let i = 1; i < path.points.length; i += 1) {
        const a = path.points[i - 1]!;
        const b = path.points[i]!;
        ctx.roads.roadSegments.push({
          ax: placement.x + a.x,
          az: placement.z + a.z,
          bx: placement.x + b.x,
          bz: placement.z + b.z,
          width: path.width,
          curveAmp: 0,
          curvePhase: 0,
          tint,
        });
      }
    }
  }
}

function regionStageContext(ctx: SceneContext, { placement }: ActiveRegion): RegionStageContext {
  const {
    assetRegistry, meadowAtmoColorUniform, meadowNightUniform, meadowSnowUniform, meadowSunsetUniform, options,
    windTimeUniform,
  } = ctx.core;
  const {
    matAccentBase, matBark, matBrass, matCanvas, matCrown, matFoliageBase, matIron, matLanternGlass, matMarble,
    matPlaster, matRoofBase, matSnowCap, matStone, matStoneDark, matTimber, matTreeBark, matWaterTile, matWindow,
    matWood, matWoodLight,
  } = ctx.materials;
  return {
    placement,
    materials: {
      stone: matStone,
      stoneDark: matStoneDark,
      marble: matMarble,
      plaster: matPlaster,
      timber: matTimber,
      wood: matWood,
      woodLight: matWoodLight,
      bark: matBark,
      treeBark: matTreeBark,
      crown: matCrown,
      iron: matIron,
      brass: matBrass,
      canvas: matCanvas,
      roof: matRoofBase,
      foliage: matFoliageBase,
      accent: matAccentBase,
      window: matWindow,
      lanternGlass: matLanternGlass,
      snowCap: matSnowCap,
      water: matWaterTile,
    },
    uniforms: {
      uTime: windTimeUniform,
      uNight: meadowNightUniform,
      uSnow: meadowSnowUniform,
      uSunset: meadowSunsetUniform,
      uAtmoColor: meadowAtmoColorUniform,
    },
    gravelTile: ctx.core.textures.gravelTile,
    assets: assetRegistry,
    groundHeight: (lx, lz) => getTerrainBaseHeight(ctx, placement.x + lx, placement.z + lz),
    isReducedMotion: () => options?.isReducedMotion?.() ?? false,
  };
}

/** 켜진 지역의 원경·근경 단계를 만든다. */
export function setupRegionStages(ctx: SceneContext): void {
  const { options, root } = ctx.core;
  const { regionField } = ctx.regions;
  ctx.regions.regionStages = createRegionStages(root, regionField.active, (instance) => regionStageContext(ctx, instance), options?.compileObject);
}

export function isThinnedByRegion(ctx: SceneContext, px: number, pz: number): boolean {
  const { regionField } = ctx.regions;
  const density = regionField.meadowDensity(px, pz);
  return density < 1 && hash2(px, pz) >= density;
}

/** 켜진 지역의 원경·근경 단계를 갱신한다. */
export function updateRegionStages(ctx: SceneContext, frame: SceneFrame): void {
  const { regionStages } = ctx.regions;
  const { cameraPos, dt, elapsed, flightAlt, nightFactor, player, sunDir } = frame;

  if (cameraPos) {
    regionStages.update({
      dt,
      elapsed,
      night: nightFactor,
      snow: ctx.core.snowStrength,
      rain: ctx.core.rainStrength,
      sunDir,
      quality: ctx.core.currentGraphicsQuality,
      cameraX: cameraPos.x,
      cameraZ: cameraPos.z,
      cameraY: cameraPos.y,
      flightAlt,
      player,
    });
  }
}

/** 초원 물체를 놓을 수 있는 땅인지 — 지역 안은 지역이 스스로 꾸민다. */
export function isMeadowGround(ctx: SceneContext, x: number, z: number): boolean {
  return ctx.regions.regionField.regionAt(x, z) === null;
}

/** 재건과 최종 종료 모두에서 에포크 소유가 아닌 공유 재질 등의 사용권을 반납한다. */
export function releaseNavalStructures(ctx: SceneContext): void {
  for (const release of ctx.regions.navalReleases ?? []) {
    try {
      release();
    } catch (error) {
      console.warn("[the-world] Naval structure cleanup failed", error);
    }
  }
  delete ctx.regions.navalReleases;
  delete ctx.regions.navalFootprints;
}
