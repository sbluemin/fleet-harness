import type { Color } from "three";
import type {
  RegionPlacement,
  RegionSurface,
  WorldRegionDefinition,
  WorldRegionId,
} from "./region-contract.js";
import { REGION_PLACEMENTS } from "./region-layout.js";

/** 지역 가장자리에서 초원 높이·색과 섞는 띠의 폭. */
export const REGION_BLEND = 30;
/** 이보다 가파른 땅(높이 / 거리)은 걸을 수 없다. */
export const REGION_MAX_SLOPE = 1.0;
const SLOPE_STEP = 0.5;

export type GroundSampler = (x: number, z: number) => number;

export interface ActiveRegion {
  readonly definition: WorldRegionDefinition;
  readonly placement: RegionPlacement;
}

/** 켜진 지역들의 땅을 월드 좌표로 묻는 창구. 켜진 지역이 없으면 모든 조회가 입력을 그대로 돌려준다. */
export interface RegionField {
  readonly active: readonly ActiveRegion[];
  regionAt(x: number, z: number): WorldRegionId | null;
  height(x: number, z: number, baseY: number): number;
  deckHeight(x: number, z: number): number | null;
  waterLevel(x: number, z: number): number | null;
  isBlocked(x: number, z: number, groundY: GroundSampler): boolean;
  surface(x: number, z: number): RegionSurface | null;
  /** 초원의 풀·들꽃을 남길 비율. 지역 밖은 1. */
  meadowDensity(x: number, z: number): number;
  /** 지역 땅 색을 `scratch`로 계산해 `color`에 섞는다. */
  tint(x: number, z: number, y: number, color: Color, scratch: Color): void;
}

export function createRegionField(definitions: readonly WorldRegionDefinition[], playRadius: number): RegionField {
  const active: ActiveRegion[] = [];
  for (const definition of definitions) {
    const placement = REGION_PLACEMENTS[definition.id];
    if (Math.hypot(placement.x, placement.z) + placement.radius <= playRadius) active.push({ definition, placement });
  }

  const outerRegions = active.filter((region) => region.definition.ground.outer);

  function find(x: number, z: number): ActiveRegion | null {
    for (let i = 0; i < active.length; i += 1) {
      const p = active[i]!.placement;
      const dx = x - p.x;
      const dz = z - p.z;
      const ground = active[i]!.definition.ground;
      if (ground.coverage ? ground.coverage(dx, dz) > 0 : dx * dx + dz * dz < p.radius * p.radius) {
        return active[i]!;
      }
    }
    return null;
  }

  function weight(region: ActiveRegion, x: number, z: number): number {
    const p = region.placement;
    const ground = region.definition.ground;
    if (ground.coverage) return ground.coverage(x - p.x, z - p.z);
    const t = Math.min(1, (p.radius - Math.hypot(x - p.x, z - p.z)) / REGION_BLEND);
    return t * t * (3 - 2 * t);
  }

  return {
    active,
    regionAt(x, z) {
      return find(x, z)?.placement.id ?? null;
    },
    height(x, z, baseY) {
      let y = baseY;
      for (let i = 0; i < outerRegions.length; i += 1) {
        const { definition, placement } = outerRegions[i]!;
        y = definition.ground.outer!.height(x - placement.x, z - placement.z, y);
      }
      const region = find(x, z);
      if (!region) return y;
      const p = region.placement;
      return y + (region.definition.ground.height(x - p.x, z - p.z, y) - y) * weight(region, x, z);
    },
    deckHeight(x, z) {
      const region = find(x, z);
      if (!region) return null;
      return region.definition.ground.deckHeight?.(x - region.placement.x, z - region.placement.z) ?? null;
    },
    waterLevel(x, z) {
      const region = find(x, z);
      if (region) {
        return region.definition.ground.waterLevel?.(x - region.placement.x, z - region.placement.z) ?? null;
      }
      for (let i = 0; i < outerRegions.length; i += 1) {
        const { definition, placement } = outerRegions[i]!;
        const level = definition.ground.outer!.waterLevel(x - placement.x, z - placement.z);
        if (level !== null) return level;
      }
      return null;
    },
    isBlocked(x, z, groundY) {
      const region = find(x, z);
      if (!region) {
        for (let i = 0; i < outerRegions.length; i += 1) {
          const { definition, placement } = outerRegions[i]!;
          const level = definition.ground.outer!.waterLevel(x - placement.x, z - placement.z);
          if (level !== null && groundY(x, z) < level) return true;
        }
        return false;
      }
      const { ground } = region.definition;
      const lx = x - region.placement.x;
      const lz = z - region.placement.z;
      if (ground.blocked?.(lx, lz)) return true;
      if ((ground.deckHeight?.(lx, lz) ?? null) !== null) return false;
      const water = ground.waterLevel?.(lx, lz) ?? null;
      if (water !== null && groundY(x, z) < water) return true;
      const slopeX = groundY(x + SLOPE_STEP, z) - groundY(x - SLOPE_STEP, z);
      const slopeZ = groundY(x, z + SLOPE_STEP) - groundY(x, z - SLOPE_STEP);
      const limit = REGION_MAX_SLOPE * SLOPE_STEP * 2;
      return slopeX * slopeX + slopeZ * slopeZ > limit * limit;
    },
    surface(x, z) {
      const region = find(x, z);
      if (!region) return null;
      const { ground } = region.definition;
      const lx = x - region.placement.x;
      const lz = z - region.placement.z;
      return ground.surface?.(lx, lz) ?? ((ground.deckHeight?.(lx, lz) ?? null) !== null ? "wood" : "grass");
    },
    meadowDensity(x, z) {
      const region = find(x, z);
      if (!region) return 1;
      const p = region.placement;
      const inside = region.definition.ground.meadow?.(x - p.x, z - p.z) ?? 0;
      return 1 - weight(region, x, z) * (1 - inside);
    },
    tint(x, z, y, color, scratch) {
      const region = find(x, z);
      if (!region?.definition.ground.tint) return;
      const p = region.placement;
      const amount = region.definition.ground.tint(x - p.x, z - p.z, y, scratch);
      if (amount > 0) color.lerp(scratch, Math.min(1, amount) * weight(region, x, z));
    },
  };
}
