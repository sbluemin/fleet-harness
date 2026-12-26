import { Group } from "three";

import {
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineStage,
  type WorldActivityOverlayProps,
  type WorldActivitySpot,
  type WorldMonggleLease,
} from "../activity-contract.js";
import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import {
  LANDMARK_THOUGHT_REGION_ORDER,
  LANDMARK_THOUGHTS,
  pickThoughtText,
  selectLandmarkThoughtVariant,
  type LandmarkThoughtVariant,
} from "./thoughts-catalog.js";
import { LandmarkThoughtsJournalCard } from "./thoughts-journal-card.js";
import {
  createInitialLandmarkThoughtState,
  pickArrivalThoughtTrigger,
  recordLandmarkThoughtSpoken,
  stepLandmarkThoughtRegion,
  THOUGHT_SPEECH_DURATION_SEC,
  type LandmarkThoughtTriggerCandidate,
  type LandmarkThoughtVisitState,
} from "./thoughts-logic.js";

const LANDMARK_THOUGHTS_ACTIVITY_ID = "landmark-thoughts" as const;

let visitState: LandmarkThoughtVisitState = createInitialLandmarkThoughtState();
let manualCycleCounter = 0;

interface ActiveThoughtLease {
  readonly lease: WorldMonggleLease;
  remainingSec: number;
}

const LANDMARK_SPOTS: readonly WorldActivitySpot[] = LANDMARK_THOUGHT_REGION_ORDER.map((regionId) => {
  const spec = LANDMARK_THOUGHTS[regionId];
  return {
    id: spec.spotId,
    regionId,
    lx: spec.lx,
    lz: spec.lz,
    radius: spec.radius,
    prompt: {
      ko: "E · 동행 속마음 듣기",
      en: "E · Hear Companion's Thought",
    },
    icon: "sparkle",
    tone: "amber",
    priority: "facility",
    isAvailable: (ctx) => ctx.companionActorIds.length > 0,
  };
});

function regionFromSpotId(spotId: string): WorldRegionId | null {
  for (let i = 0; i < LANDMARK_THOUGHT_REGION_ORDER.length; i += 1) {
    const id = LANDMARK_THOUGHT_REGION_ORDER[i]!;
    if (LANDMARK_THOUGHTS[id].spotId === spotId) return id;
  }
  return null;
}

function createLandmarkThoughtsStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  root.name = "activity-landmark-thoughts";
  const activeLeases: ActiveThoughtLease[] = [];
  const candidateScratch: LandmarkThoughtTriggerCandidate[] = [];

  function releaseFinishedLeases(dt: number, playerX: number, playerZ: number): void {
    for (let i = activeLeases.length - 1; i >= 0; i -= 1) {
      const entry = activeLeases[i]!;
      entry.remainingSec -= dt;
      const pos = entry.lease.getPosition();
      const tooFar = pos !== null && Math.hypot(pos.x - playerX, pos.z - playerZ) > 28;
      if (!entry.lease.active || entry.remainingSec <= 0 || tooFar) {
        if (entry.lease.active) {
          entry.lease.release();
        }
        activeLeases.splice(i, 1);
      }
    }
  }

  function releaseAllActiveLeases(): void {
    for (let i = 0; i < activeLeases.length; i += 1) {
      const entry = activeLeases[i]!;
      if (entry.lease.active) entry.lease.release();
    }
    activeLeases.length = 0;
  }

  function performThought(
    regionId: WorldRegionId,
    actorId: string,
    actorName: string,
    variant: LandmarkThoughtVariant,
    playerX: number,
    playerZ: number,
  ): boolean {
    const spec = LANDMARK_THOUGHTS[regionId];
    const lease = ctx.borrowMonggle(actorId, { includeCompanions: true });
    if (!lease) return false;

    const pos = lease.getPosition();
    const mx = pos?.x ?? playerX;
    const mz = pos?.z ?? playerZ;
    const my = ctx.getGroundHeight(mx, mz);

    // Hold the companion facing the player for the emote beat, then release back to companion walk
    // while the speech bubble continues smoothly.
    lease.moveTo(mx, mz, { faceX: playerX, faceZ: playerZ });
    lease.emote(variant.emote, variant.emoteDurationSec);
    lease.speak(pickThoughtText(variant.text, ctx.getLocale()), THOUGHT_SPEECH_DURATION_SEC);

    activeLeases.push({
      lease,
      remainingSec: Math.min(2.6, Math.max(1.4, variant.emoteDurationSec)),
    });

    ctx.spawnBurst(mx, my + 1.25, mz, spec.sparkleHex, 12);
    ctx.playSfx("chime");

    visitState = recordLandmarkThoughtSpoken(visitState, regionId, actorId, actorName, variant);
    void ctx.getStorage().mutate({
      recordOps: [{ id: spec.recordId, mode: "add", value: 1 }],
    });
    return true;
  }

  return {
    root,
    update(frame) {
      if (activeLeases.length > 0) {
        if (frame.currentRegionId !== visitState.currentRegionId) {
          releaseAllActiveLeases();
        } else {
          releaseFinishedLeases(frame.dt, frame.playerX, frame.playerZ);
        }
      }

      const companionIds = ctx.getCompanionActorIds();
      if (companionIds.length === 0) {
        if (visitState.currentRegionId !== null) {
          visitState = stepLandmarkThoughtRegion(visitState, null, frame.dt);
        }
        return;
      }

      visitState = stepLandmarkThoughtRegion(visitState, frame.currentRegionId, frame.dt);
      if (frame.currentRegionId === null) return;

      const resting = ctx.getRestingMonggles({
        nearX: frame.playerX,
        nearZ: frame.playerZ,
        maxDistance: 28,
        includeCompanions: true,
        includeLeased: false,
      });

      candidateScratch.length = 0;
      for (let i = 0; i < resting.length; i += 1) {
        const m = resting[i]!;
        if (!m.isCompanion) continue;
        candidateScratch.push({
          actorId: m.id,
          actorName: m.name,
          x: m.x,
          z: m.z,
        });
      }

      const trigger = pickArrivalThoughtTrigger(
        visitState,
        candidateScratch,
        frame.playerX,
        frame.playerZ,
        companionIds,
      );
      if (!trigger) return;

      performThought(
        trigger.regionId,
        trigger.companion.actorId,
        trigger.companion.actorName,
        trigger.variant,
        frame.playerX,
        frame.playerZ,
      );
    },
    onCommand(command, payload) {
      if (command === "world-leave") {
        releaseAllActiveLeases();
        return;
      }
      if (command !== "listen") return;
      if (!payload || typeof payload !== "object") return;
      const req = payload as {
        readonly regionId?: WorldRegionId | undefined;
        readonly playerX?: number | undefined;
        readonly playerZ?: number | undefined;
        readonly cycle?: boolean | undefined;
      };
      const regionId = req.regionId;
      if (!regionId) return;

      releaseAllActiveLeases();

      const companions = ctx.getRestingMonggles({
        nearX: req.playerX,
        nearZ: req.playerZ,
        includeCompanions: true,
        includeLeased: false,
      }).filter((m) => m.isCompanion);
      if (companions.length === 0) return;

      if (req.cycle) manualCycleCounter += 1;
      const chosen = companions[manualCycleCounter % companions.length]!;
      const extraOffset =
        req.cycle && companions.length === 1 ? manualCycleCounter : 0;
      const variant = selectLandmarkThoughtVariant(regionId, chosen.id, extraOffset);

      performThought(
        regionId,
        chosen.id,
        chosen.name,
        variant,
        req.playerX ?? chosen.x,
        req.playerZ ?? chosen.z,
      );
    },
    dispose() {
      releaseAllActiveLeases();
      visitState = createInitialLandmarkThoughtState();
    },
  };
}

function LandmarkThoughtsOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const payload = session.payload as { readonly regionId?: WorldRegionId } | undefined;
  const regionId: WorldRegionId =
    payload?.regionId ?? ctx.currentRegionId ?? "forest";

  const companions = ctx.restingMonggles.filter((m) => m.isCompanion);
  const recent = visitState.recentByRegion[regionId];
  const fallbackCompanion = companions[0];
  const speakerName =
    recent?.actorName ?? fallbackCompanion?.name ?? (ctx.locale === "en" ? "Companion" : "동행 몽글");
  const variant =
    recent?.variant ??
    selectLandmarkThoughtVariant(regionId, fallbackCompanion?.id ?? "default");
  const quoteText = pickThoughtText(variant.text, ctx.locale);

  const heardRegions = {} as Record<WorldRegionId, number>;
  for (let i = 0; i < LANDMARK_THOUGHT_REGION_ORDER.length; i += 1) {
    const id = LANDMARK_THOUGHT_REGION_ORDER[i]!;
    heardRegions[id] = ctx.storage.getRecord(LANDMARK_THOUGHTS[id].recordId);
  }

  return (
    <div
      className="the-world-landmark-thoughts-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <LandmarkThoughtsJournalCard
        currentRegionId={regionId}
        speakerName={speakerName}
        quoteText={quoteText}
        heardRegions={heardRegions}
        canListenAnother={companions.length > 1}
        locale={ctx.locale}
        onListenAgain={() => {
          ctx.sendEngineCommand("listen", {
            regionId,
            playerX: ctx.playerX,
            playerZ: ctx.playerZ,
            cycle: true,
          });
          onClose();
        }}
        onClose={onClose}
      />
    </div>
  );
}

export const landmarkThoughtsActivity: WorldActivityDefinition = {
  id: LANDMARK_THOUGHTS_ACTIVITY_ID,
  spots: LANDMARK_SPOTS,
  createStage: createLandmarkThoughtsStage,
  onInteract(spot, ctx) {
    const regionId = regionFromSpotId(spot.spot.id) ?? ctx.currentRegionId;
    if (!regionId || ctx.companionActorIds.length === 0) return;

    ctx.sendEngineCommand("listen", {
      regionId,
      playerX: ctx.playerX,
      playerZ: ctx.playerZ,
      cycle: false,
    });
    ctx.openOverlay({ regionId });
  },
  Overlay: LandmarkThoughtsOverlay,
};
