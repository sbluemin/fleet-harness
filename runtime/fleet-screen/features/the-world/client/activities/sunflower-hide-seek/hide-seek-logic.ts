import {
  pickNextHideSpot,
  SUNFLOWER_HIDE_SPOTS,
  type SunflowerHideSpot,
} from "./hide-spots.js";

export type HideSeekPhase = "idle" | "hiding" | "seeking" | "found";

export interface HideSeekRoundSnapshot {
  readonly phase: HideSeekPhase;
  readonly roundNumber: number;
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly wasCompanion: boolean;
  readonly spot: SunflowerHideSpot | null;
  readonly targetWorldX: number;
  readonly targetWorldZ: number;
  readonly phaseElapsedSec: number;
  readonly giggleShown: boolean;
  readonly lastSpotId: string | null;
  readonly recentSpotIds: readonly string[];
}

export interface HideSeekStartInput {
  readonly actorId: string;
  readonly actorName: string;
  readonly wasCompanion: boolean;
  readonly regionOriginX: number;
  readonly regionOriginZ: number;
  readonly rng?: (() => number) | undefined;
}

export const HIDE_SEEK_AUTO_FIND_RADIUS = 2.65;
export const HIDE_SEEK_INTERACT_FIND_RADIUS = 4.2;
export const HIDE_SEEK_GIGGLE_TRIGGER_RADIUS = 10.5;
export const HIDE_SEEK_HIDE_SETTLE_SEC = 1.65;
export const HIDE_SEEK_MAX_HIDE_WAIT_SEC = 5.5;
export const HIDE_SEEK_CELEBRATE_SEC = 3.2;

const MAX_RECENT_SPOTS = Math.max(1, SUNFLOWER_HIDE_SPOTS.length - 3);

export function createInitialHideSeekState(): HideSeekRoundSnapshot {
  return {
    phase: "idle",
    roundNumber: 0,
    actorId: null,
    actorName: null,
    wasCompanion: false,
    spot: null,
    targetWorldX: 0,
    targetWorldZ: 0,
    phaseElapsedSec: 0,
    giggleShown: false,
    lastSpotId: null,
    recentSpotIds: [],
  };
}

export function startHideSeekRound(
  prev: HideSeekRoundSnapshot,
  input: HideSeekStartInput,
): HideSeekRoundSnapshot {
  const spot = pickNextHideSpot(prev.lastSpotId, prev.recentSpotIds, input.rng);
  const nextRecent = [...prev.recentSpotIds, spot.id].slice(-MAX_RECENT_SPOTS);
  return {
    phase: "hiding",
    roundNumber: prev.roundNumber + 1,
    actorId: input.actorId,
    actorName: input.actorName,
    wasCompanion: input.wasCompanion,
    spot,
    targetWorldX: input.regionOriginX + spot.lx,
    targetWorldZ: input.regionOriginZ + spot.lz,
    phaseElapsedSec: 0,
    giggleShown: false,
    lastSpotId: spot.id,
    recentSpotIds: nextRecent,
  };
}

export function transitionHideSeekToSeeking(
  state: HideSeekRoundSnapshot,
): HideSeekRoundSnapshot {
  if (state.phase !== "hiding") return state;
  return {
    ...state,
    phase: "seeking",
    phaseElapsedSec: 0,
  };
}

export function markHideSeekGiggleShown(
  state: HideSeekRoundSnapshot,
): HideSeekRoundSnapshot {
  if (state.giggleShown) return state;
  return { ...state, giggleShown: true };
}

export function markHideSeekFound(
  state: HideSeekRoundSnapshot,
): HideSeekRoundSnapshot {
  if (state.phase !== "seeking" && state.phase !== "hiding") return state;
  return {
    ...state,
    phase: "found",
    phaseElapsedSec: 0,
  };
}

export function finishHideSeekRound(
  state: HideSeekRoundSnapshot,
): HideSeekRoundSnapshot {
  return {
    ...state,
    phase: "idle",
    actorId: null,
    actorName: null,
    wasCompanion: false,
    spot: null,
    targetWorldX: 0,
    targetWorldZ: 0,
    phaseElapsedSec: 0,
    giggleShown: false,
  };
}

export function advanceHideSeekTimer(
  state: HideSeekRoundSnapshot,
  dt: number,
): HideSeekRoundSnapshot {
  if (state.phase === "idle") return state;
  return {
    ...state,
    phaseElapsedSec: state.phaseElapsedSec + Math.max(0, dt),
  };
}
