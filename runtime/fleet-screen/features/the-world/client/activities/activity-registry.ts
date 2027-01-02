import type { ConsoleLocale } from "@fleet-console/i18n";

import {
  resolveActivitySpotWorldPos,
  type ResolvedWorldActivitySpot,
  type WorldActivityAmbientSound,
  type WorldActivityDefinition,
  type WorldActivityQueryContext,
  type WorldActivitySeatAction,
  type WorldActivitySeatView,
  type WorldActivityStorageReader,
  type WorldSeatSpec,
} from "./activity-contract.js";

/**
 * 등록된 월드 활동(`WORLD_ACTIVITIES`)의 자리·착석 추가 버튼·배경음을 조회하는 공용 레지스트리.
 *
 * 정적 자리는 초기화 시 1회 월드 좌표로 풀어 두어 매 프레임 근접 판정 시 0-GC로 동작한다.
 */

export interface NearestActivitySpotMatch {
  readonly spot: ResolvedWorldActivitySpot;
  readonly dist: number;
}

export interface ResolvedActivitySeatAction {
  readonly key: string;
  readonly activityId: string;
  readonly action: WorldActivitySeatAction;
}

export interface NotebookActivity {
  readonly id: string;
  readonly entry: NonNullable<WorldActivityDefinition["notebook"]>;
  readonly destination?: ResolvedWorldActivitySpot | undefined;
  readonly challenge: boolean;
}

export interface WorldActivityRegistry {
  readonly notebook: readonly NotebookActivity[];
  readonly activities: readonly WorldActivityDefinition[];
  readonly byId: ReadonlyMap<string, WorldActivityDefinition>;
  readonly staticSpots: readonly ResolvedWorldActivitySpot[];
  readonly ambientSounds: readonly WorldActivityAmbientSound[];
  findNearestSpot(
    px: number,
    pz: number,
    queryCtx: WorldActivityQueryContext,
  ): NearestActivitySpotMatch | null;
  getSeatActions(
    seat: WorldSeatSpec,
    queryCtx: WorldActivityQueryContext,
  ): readonly ResolvedActivitySeatAction[];
  describeSeat(
    seat: WorldSeatSpec,
    queryCtx: WorldActivityQueryContext,
    locale: ConsoleLocale | undefined,
  ): WorldActivitySeatView | null;
  getUnlockedAmbientSounds(
    storage: WorldActivityStorageReader,
  ): readonly WorldActivityAmbientSound[];
  getAmbientSoundById(id: string): WorldActivityAmbientSound | null;
}

export function createWorldActivityRegistry(
  activities: readonly WorldActivityDefinition[],
): WorldActivityRegistry {
  const notebook: NotebookActivity[] = [];
  const byId = new Map<string, WorldActivityDefinition>();
  const staticSpots: ResolvedWorldActivitySpot[] = [];
  const dynamicActivities: WorldActivityDefinition[] = [];
  const seatActionEntries: { readonly activityId: string; readonly action: WorldActivitySeatAction }[] = [];
  const ambientSounds: WorldActivityAmbientSound[] = [];
  const ambientById = new Map<string, WorldActivityAmbientSound>();

  for (let i = 0; i < activities.length; i += 1) {
    const act = activities[i]!;
    if (byId.has(act.id)) continue;
    byId.set(act.id, act);
    if (act.spots) {
      for (let j = 0; j < act.spots.length; j += 1) {
        const spot = act.spots[j]!;
        const pos = resolveActivitySpotWorldPos(spot);
        staticSpots.push({
          key: `${act.id}:${spot.id}`,
          activityId: act.id,
          spot,
          worldX: pos.x,
          worldZ: pos.z,
          priority: spot.priority ?? "facility",
        });
      }
    }
    const entry = act.notebook ?? act.challenge;
    if (entry) {
      const destination = staticSpots.find(s => s.activityId === act.id);
      if (destination || act.challenge) notebook.push({ id: act.id, entry, destination, challenge: !!act.challenge });
    }
    if (act.getDynamicSpots) {
      dynamicActivities.push(act);
    }
    if (act.seatActions) {
      for (let j = 0; j < act.seatActions.length; j += 1) {
        seatActionEntries.push({ activityId: act.id, action: act.seatActions[j]! });
      }
    }
    if (act.ambientSounds) {
      for (let j = 0; j < act.ambientSounds.length; j += 1) {
        const sound = act.ambientSounds[j]!;
        if (!ambientById.has(sound.id)) {
          ambientById.set(sound.id, sound);
          ambientSounds.push(sound);
        }
      }
    }
  }

  return {
    activities,
    notebook,
    byId,
    staticSpots,
    ambientSounds,
    findNearestSpot(px, pz, queryCtx) {
      let bestFacility: ResolvedWorldActivitySpot | null = null;
      let bestFacilityDistSq = Number.POSITIVE_INFINITY;
      let bestAmbient: ResolvedWorldActivitySpot | null = null;
      let bestAmbientDistSq = Number.POSITIVE_INFINITY;

      for (let i = 0; i < staticSpots.length; i += 1) {
        const entry = staticSpots[i]!;
        const dx = px - entry.worldX;
        const dz = pz - entry.worldZ;
        const r = entry.spot.radius;
        const distSq = dx * dx + dz * dz;
        if (distSq > r * r) continue;
        if (entry.spot.isAvailable && !entry.spot.isAvailable(queryCtx)) continue;
        if (entry.priority === "facility") {
          if (distSq < bestFacilityDistSq) {
            bestFacilityDistSq = distSq;
            bestFacility = entry;
          }
        } else if (distSq < bestAmbientDistSq) {
          bestAmbientDistSq = distSq;
          bestAmbient = entry;
        }
      }

      for (let i = 0; i < dynamicActivities.length; i += 1) {
        const act = dynamicActivities[i]!;
        const spots = act.getDynamicSpots!(queryCtx);
        for (let j = 0; j < spots.length; j += 1) {
          const spot = spots[j]!;
          const pos = resolveActivitySpotWorldPos(spot);
          const dx = px - pos.x;
          const dz = pz - pos.z;
          const r = spot.radius;
          const distSq = dx * dx + dz * dz;
          if (distSq > r * r) continue;
          if (spot.isAvailable && !spot.isAvailable(queryCtx)) continue;
          const priority = spot.priority ?? "ambient";
          const resolved: ResolvedWorldActivitySpot = {
            key: `${act.id}:${spot.id}`,
            activityId: act.id,
            spot,
            worldX: pos.x,
            worldZ: pos.z,
            priority,
          };
          if (priority === "facility") {
            if (distSq < bestFacilityDistSq) {
              bestFacilityDistSq = distSq;
              bestFacility = resolved;
            }
          } else if (distSq < bestAmbientDistSq) {
            bestAmbientDistSq = distSq;
            bestAmbient = resolved;
          }
        }
      }

      if (bestFacility !== null) {
        return { spot: bestFacility, dist: Math.sqrt(bestFacilityDistSq) };
      }
      if (bestAmbient !== null) {
        return { spot: bestAmbient, dist: Math.sqrt(bestAmbientDistSq) };
      }
      return null;
    },
    getSeatActions(seat, queryCtx) {
      if (seatActionEntries.length === 0) return [];
      const seatKind = seat.kind ?? "scenic";
      const out: ResolvedActivitySeatAction[] = [];
      const seatQueryCtx = { ...queryCtx, seat };
      for (let i = 0; i < seatActionEntries.length; i += 1) {
        const entry = seatActionEntries[i]!;
        const { action } = entry;
        if (action.seatKinds && !action.seatKinds.includes(seatKind)) continue;
        if (action.seatIds && !action.seatIds.includes(seat.id)) continue;
        if (action.isAvailable && !action.isAvailable(seatQueryCtx)) continue;
        out.push({
          key: `${entry.activityId}:${action.id}`,
          activityId: entry.activityId,
          action,
        });
      }
      return out;
    },
    describeSeat(seat, queryCtx, locale) {
      for (const activity of activities) {
        const view = activity.describeSeat?.(seat, queryCtx, locale);
        if (view) return view;
      }
      return null;
    },
    getUnlockedAmbientSounds(storage) {
      if (ambientSounds.length === 0) return [];
      return ambientSounds.filter((sound) => storage.getRecord(sound.unlockRecordId ?? sound.id) > 0);
    },
    getAmbientSoundById(id) {
      return ambientById.get(id) ?? null;
    },
  };
}
