import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import {
  LANDMARK_THOUGHTS,
  selectLandmarkThoughtVariant,
  type LandmarkThoughtVariant,
} from "./thoughts-catalog.js";

export interface LandmarkThoughtVisitState {
  readonly currentRegionId: WorldRegionId | null;
  readonly regionDwellSec: number;
  /** Whether a companion has already shared their thought during this region visit. */
  readonly spokenThisVisit: boolean;
  /** Companion actor ID that last spoke in the current visit. */
  readonly lastSpokenActorId: string | null;
  /** Tracks which `(regionId, actorId)` pairs spoke so a new companion in the same region gets a turn. */
  readonly spokenPairsThisVisit: readonly string[];
  /** Latest heard thought per region (in-memory for the journal overlay). */
  readonly recentByRegion: Readonly<
    Partial<
      Record<
        WorldRegionId,
        {
          readonly actorId: string;
          readonly actorName: string;
          readonly variant: LandmarkThoughtVariant;
        }
      >
    >
  >;
}

export interface LandmarkThoughtTriggerCandidate {
  readonly actorId: string;
  readonly actorName: string;
  readonly x: number;
  readonly z: number;
}

export const THOUGHT_ARRIVAL_DWELL_SEC = 0.85;
export const THOUGHT_COMPANION_MAX_DIST = 26;
export const THOUGHT_SPEECH_DURATION_SEC = 6.5;

export function createInitialLandmarkThoughtState(): LandmarkThoughtVisitState {
  return {
    currentRegionId: null,
    regionDwellSec: 0,
    spokenThisVisit: false,
    lastSpokenActorId: null,
    spokenPairsThisVisit: [],
    recentByRegion: {},
  };
}

/**
 * Advances region dwell tracking. Entering a new region (or leaving all regions)
 * resets the per-visit trigger gate so each visit speaks at most once.
 */
export function stepLandmarkThoughtRegion(
  state: LandmarkThoughtVisitState,
  regionId: WorldRegionId | null,
  dt: number,
): LandmarkThoughtVisitState {
  if (regionId !== state.currentRegionId) {
    return {
      ...state,
      currentRegionId: regionId,
      regionDwellSec: regionId === null ? 0 : Math.max(0, dt),
      spokenThisVisit: false,
      lastSpokenActorId: null,
      spokenPairsThisVisit: [],
    };
  }
  if (regionId === null) return state;
  return {
    ...state,
    regionDwellSec: state.regionDwellSec + Math.max(0, dt),
  };
}

/**
 * Picks an accompanying resting monggle eligible to share their landmark thought
 * on arrival. Returns `null` if already spoken on this visit, not settled yet,
 * or no companion is nearby.
 */
export function pickArrivalThoughtTrigger(
  state: LandmarkThoughtVisitState,
  companions: readonly LandmarkThoughtTriggerCandidate[],
  playerX: number,
  playerZ: number,
  activeCompanionIds?: readonly string[],
): {
  readonly regionId: WorldRegionId;
  readonly companion: LandmarkThoughtTriggerCandidate;
  readonly variant: LandmarkThoughtVariant;
} | null {
  const regionId = state.currentRegionId;
  if (!regionId || companions.length === 0) return null;
  if (state.regionDwellSec < THOUGHT_ARRIVAL_DWELL_SEC) return null;

  // One automatic inner thought per visit — unless the player brought a different
  // companion who has not spoken yet during this visit and replaced the previous one.
  // Check against full active companion membership so a briefly leased speaker does not
  // look absent and trigger a second companion on the next frame.
  if (state.spokenThisVisit) {
    const previousStillHere =
      state.lastSpokenActorId !== null &&
      (activeCompanionIds
        ? activeCompanionIds.includes(state.lastSpokenActorId)
        : companions.some((c) => c.actorId === state.lastSpokenActorId));
    if (previousStillHere) return null;
  }

  // Pick the closest nearby companion that hasn't already spoken on this visit.
  let best: LandmarkThoughtTriggerCandidate | null = null;
  let bestDistSq = THOUGHT_COMPANION_MAX_DIST * THOUGHT_COMPANION_MAX_DIST;
  for (let i = 0; i < companions.length; i += 1) {
    const c = companions[i]!;
    const pairKey = `${regionId}:${c.actorId}`;
    if (state.spokenPairsThisVisit.includes(pairKey)) continue;
    const dx = c.x - playerX;
    const dz = c.z - playerZ;
    const d2 = dx * dx + dz * dz;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      best = c;
    }
  }
  if (!best) return null;

  let variant = selectLandmarkThoughtVariant(regionId, best.actorId);
  const recent = state.recentByRegion[regionId];
  if (recent && recent.actorId !== best.actorId && recent.variant.voiceId === variant.voiceId) {
    variant = selectLandmarkThoughtVariant(regionId, best.actorId, 1);
  }
  return { regionId, companion: best, variant };
}

export function recordLandmarkThoughtSpoken(
  state: LandmarkThoughtVisitState,
  regionId: WorldRegionId,
  actorId: string,
  actorName: string,
  variant: LandmarkThoughtVariant,
): LandmarkThoughtVisitState {
  const pairKey = `${regionId}:${actorId}`;
  const nextPairs = state.spokenPairsThisVisit.includes(pairKey)
    ? state.spokenPairsThisVisit
    : [...state.spokenPairsThisVisit, pairKey];
  return {
    ...state,
    spokenThisVisit: state.currentRegionId === regionId ? true : state.spokenThisVisit,
    lastSpokenActorId: state.currentRegionId === regionId ? actorId : state.lastSpokenActorId,
    spokenPairsThisVisit: state.currentRegionId === regionId ? nextPairs : state.spokenPairsThisVisit,
    recentByRegion: {
      ...state.recentByRegion,
      [regionId]: { actorId, actorName, variant },
    },
  };
}

export function getLandmarkThoughtRecordId(regionId: WorldRegionId): `thought:${WorldRegionId}` {
  return LANDMARK_THOUGHTS[regionId].recordId;
}
