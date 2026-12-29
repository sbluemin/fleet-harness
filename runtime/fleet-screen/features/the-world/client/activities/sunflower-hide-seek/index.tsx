import {
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineStage,
  type WorldActivityOverlayProps,
  type WorldActivitySpot,
  type WorldMonggleLease,
} from "../activity-contract.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { HideSeekCard } from "./hide-seek-card.js";
import {
  advanceHideSeekTimer,
  createInitialHideSeekState,
  finishHideSeekRound,
  HIDE_SEEK_AUTO_FIND_RADIUS,
  HIDE_SEEK_CELEBRATE_SEC,
  HIDE_SEEK_HIDE_SETTLE_SEC,
  HIDE_SEEK_INTERACT_FIND_RADIUS,
  HIDE_SEEK_MAX_HIDE_WAIT_SEC,
  markHideSeekFound,
  markHideSeekGiggleShown,
  startHideSeekRound,
  transitionHideSeekToSeeking,
  type HideSeekRoundSnapshot,
} from "./hide-seek-logic.js";
import { createHideSeekProps } from "./hide-seek-props.js";
import {
  HIDE_SEEK_DUTY_RETURN_LINES,
  HIDE_SEEK_FOUND_EMOTES,
  HIDE_SEEK_FOUND_LINES,
  HIDE_SEEK_GIGGLE_LINES,
  HIDE_SEEK_START_LINES,
  pickHideSeekLine,
  SUNFLOWER_BARN_STAGING,
  SUNFLOWER_HIDE_SEEK_START,
} from "./hide-spots.js";

const HIDE_SEEK_ACTIVITY_ID = "sunflower-hide-seek" as const;
const HIDE_SEEK_FIND_SPOT_ID = "sunflower-hide-seek-find" as const;
const HIDE_SEEK_RECORD_ID = "hide_seek:found" as const;

const GIGGLE_REVEAL_RADIUS = 6.5;
const FARM_COMPANION_NEAR_DIST = 38;
const DISTANT_MONGGLE_THRESHOLD = 32;
const HIDE_SETTLE_PLAYER_MIN_DIST = 20;
const LEAVE_FARM_CANCEL_DIST = 148;
const FARM_PROPS_SHOW_DIST = 125;
const FARM_PROPS_HIDE_DIST = 145;
const SIT_REFRESH_INTERVAL_SEC = 6.5;

const EMPTY_SPOTS: readonly WorldActivitySpot[] = Object.freeze([]);

let currentRound: HideSeekRoundSnapshot = createInitialHideSeekState();
let dynamicFindSpotCache: readonly WorldActivitySpot[] = EMPTY_SPOTS;
let dynamicFindCacheKey = "";

function syncDynamicFindSpot(): void {
  if (currentRound.phase !== "seeking" || !currentRound.spot) {
    dynamicFindSpotCache = EMPTY_SPOTS;
    dynamicFindCacheKey = "";
    return;
  }
  const key = `${currentRound.roundNumber}:${currentRound.targetWorldX.toFixed(2)}:${currentRound.targetWorldZ.toFixed(2)}`;
  if (key === dynamicFindCacheKey) return;
  dynamicFindCacheKey = key;
  dynamicFindSpotCache = [
    {
      id: HIDE_SEEK_FIND_SPOT_ID,
      x: currentRound.targetWorldX,
      z: currentRound.targetWorldZ,
      radius: HIDE_SEEK_INTERACT_FIND_RADIUS,
      prompt: {
        ko: "찾았다!",
        en: "Found you!",
      },
      icon: "sparkle",
      tone: "amber",
      priority: "facility",
    },
  ];
}

function createHideSeekStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const farm = ctx.getRegionPlacement("sunflower");
  const signWorldX = farm.x + SUNFLOWER_HIDE_SEEK_START.lx;
  const signWorldZ = farm.z + SUNFLOWER_HIDE_SEEK_START.lz;
  const signWorldY = ctx.getGroundHeight(signWorldX, signWorldZ);
  const stagingWorldX = farm.x + SUNFLOWER_BARN_STAGING.lx;
  const stagingWorldZ = farm.z + SUNFLOWER_BARN_STAGING.lz;

  const props = createHideSeekProps(signWorldX, signWorldY, signWorldZ);
  props.root.visible = false;
  let activeLease: WorldMonggleLease | null = null;
  let relocatedOrigin: { readonly x: number; readonly z: number } | null = null;
  let sitRefreshElapsed = 0;

  function clearRound(releaseLease: boolean, restoreRelocatedOrigin = false): void {
    if (releaseLease && activeLease?.active) {
      if (restoreRelocatedOrigin && relocatedOrigin && !currentRound.wasCompanion) {
        activeLease.placeAt(relocatedOrigin.x, relocatedOrigin.z, { allowNearPlayer: true });
      }
      activeLease.setLabelHidden(false);
      activeLease.release();
    }
    activeLease = null;
    relocatedOrigin = null;
    sitRefreshElapsed = 0;
    props.setRustleTarget(0, 0, 0, false);
    currentRound = finishHideSeekRound(currentRound);
    syncDynamicFindSpot();
  }

  function handleRevoked(_actorId: string, reason: "duty" | "removed" | "disposed"): void {
    // Duty revocation automatically restores the nameplate and returns the monggle to its village.
    // Non-companion monggles do not trigger onCompanionDutyReturn, so give them a brief farewell line (no toast).
    if (reason === "duty" && !currentRound.wasCompanion && activeLease) {
      activeLease.speak(
        pickHideSeekLine(HIDE_SEEK_DUTY_RETURN_LINES, currentRound.roundNumber, ctx.getLocale()),
        3.6,
      );
    }
    clearRound(false);
  }

  function startRound(playerX: number, playerZ: number): void {
    clearRound(true);

    const locale = ctx.getLocale();
    // Prefer an accompanying resting monggle already at Sunflower Farm so they run straight
    // from beside the player; otherwise recruit a free non-companion resting monggle.
    const farmCompanions = ctx.getRestingMonggles({
      nearX: signWorldX,
      nearZ: signWorldZ,
      maxDistance: FARM_COMPANION_NEAR_DIST,
      includeCompanions: true,
      includeLeased: false,
    }).filter((m) => m.isCompanion);

    const candidate =
      farmCompanions[0] ??
      ctx.getRestingMonggles({
        nearX: signWorldX,
        nearZ: signWorldZ,
        includeCompanions: false,
        includeLeased: false,
      })[0];

    if (!candidate) return;

    const lease = ctx.borrowMonggle(candidate.id, {
      includeCompanions: candidate.isCompanion,
      onRevoked: handleRevoked,
    });
    if (!lease) return;

    activeLease = lease;
    currentRound = startHideSeekRound(currentRound, {
      actorId: candidate.id,
      actorName: candidate.name,
      wasCompanion: candidate.isCompanion,
      regionOriginX: farm.x,
      regionOriginZ: farm.z,
    });
    syncDynamicFindSpot();

    const pos = lease.getPosition();
    const distFromFarm = pos ? Math.hypot(pos.x - signWorldX, pos.z - signWorldZ) : Number.POSITIVE_INFINITY;
    if (distFromFarm > DISTANT_MONGGLE_THRESHOLD) {
      if (pos && !candidate.isCompanion) {
        relocatedOrigin = { x: pos.x, z: pos.z };
      }
      // Bring distant plaza monggles behind the red barn first so they never pop in front of the player.
      lease.placeAt(stagingWorldX, stagingWorldZ, { faceX: playerX, faceZ: playerZ });
    }

    const startLine = pickHideSeekLine(HIDE_SEEK_START_LINES, currentRound.roundNumber, locale);
    lease.setLabelHidden(false);
    lease.speak(startLine, 2.8);
    lease.emote("wave", 1.2);
    lease.moveTo(currentRound.targetWorldX, currentRound.targetWorldZ, {
      faceX: playerX,
      faceZ: playerZ,
    });
    ctx.playSfx("select");
  }

  function settleIntoHiding(playerX: number, playerZ: number): void {
    if (!activeLease?.active || currentRound.phase !== "hiding") return;
    const curPos = activeLease.getPosition();
    const distToTarget = curPos
      ? Math.hypot(curPos.x - currentRound.targetWorldX, curPos.z - currentRound.targetWorldZ)
      : Number.POSITIVE_INFINITY;

    if (distToTarget > 1.2) {
      // Burst golden sunflower petals as the monggle ducks deep into the rows so the dive feels natural.
      if (curPos) {
        const curY = ctx.getGroundHeight(curPos.x, curPos.z);
        ctx.spawnBurst(curPos.x, curY + 0.95, curPos.z, 0xfacc15, 22);
        ctx.spawnBurst(curPos.x, curY + 1.25, curPos.z, 0xfde047, 14);
      }
      activeLease.placeAt(currentRound.targetWorldX, currentRound.targetWorldZ, {
        faceX: playerX,
        faceZ: playerZ,
      });
    }

    const finalPos = activeLease.getPosition();
    const hx = finalPos?.x ?? currentRound.targetWorldX;
    const hz = finalPos?.z ?? currentRound.targetWorldZ;
    const hy = ctx.getGroundHeight(hx, hz);
    if (distToTarget > 1.2) {
      ctx.spawnBurst(hx, hy + 1.0, hz, 0xfacc15, 10);
    }

    currentRound = {
      ...transitionHideSeekToSeeking(currentRound),
      targetWorldX: hx,
      targetWorldZ: hz,
    };
    syncDynamicFindSpot();

    sitRefreshElapsed = 0;
    activeLease.emote("sit", 8);
    activeLease.setLabelHidden(true);
    props.setRustleTarget(hx, hy, hz, true);
  }

  function handleFound(playerX: number, playerZ: number): void {
    if (currentRound.phase !== "seeking" && currentRound.phase !== "hiding") return;
    const locale = ctx.getLocale();
    const roundNum = currentRound.roundNumber;
    currentRound = markHideSeekFound(currentRound);
    syncDynamicFindSpot();
    props.setRustleTarget(0, 0, 0, false);

    if (activeLease?.active) {
      const pos = activeLease.getPosition();
      const fx = pos?.x ?? currentRound.targetWorldX;
      const fz = pos?.z ?? currentRound.targetWorldZ;
      const fy = ctx.getGroundHeight(fx, fz);

      activeLease.setLabelHidden(false);
      activeLease.moveTo(fx, fz, { faceX: playerX, faceZ: playerZ });
      const celebrateEmote = HIDE_SEEK_FOUND_EMOTES[roundNum % HIDE_SEEK_FOUND_EMOTES.length]!;
      activeLease.emote(celebrateEmote, 2.4);
      activeLease.speak(pickHideSeekLine(HIDE_SEEK_FOUND_LINES, roundNum, locale), 4.5);
      ctx.spawnBurst(fx, fy + 1.15, fz, 0xfacc15, 18);
    }

    ctx.triggerPlayerEmote("cheer");
    ctx.playSfx("cheer");
    void ctx.getStorage().mutate({
      recordOps: [{ id: HIDE_SEEK_RECORD_ID, mode: "add", value: 1 }],
    });
  }

  return {
    root: props.root,
    update(frame) {
      const camDistFromFarm = Math.hypot(frame.cameraX - farm.x, frame.cameraZ - farm.z);
      const propLimit = props.root.visible ? FARM_PROPS_HIDE_DIST : FARM_PROPS_SHOW_DIST;
      props.root.visible = camDistFromFarm <= propLimit;
      if (props.root.visible) {
        props.update(frame.elapsed, frame.playerX, frame.playerZ, frame.night, ctx.isReducedMotion());
      }

      if (currentRound.phase === "idle") return;
      if (activeLease && !activeLease.active) {
        clearRound(false);
        return;
      }

      // Quietly end the round (no toast) if the Admiral leaves Sunflower Farm with margin past the 104m border.
      const playerDistFromFarm = Math.hypot(frame.playerX - farm.x, frame.playerZ - farm.z);
      if (playerDistFromFarm > LEAVE_FARM_CANCEL_DIST) {
        clearRound(true, true);
        return;
      }

      currentRound = advanceHideSeekTimer(currentRound, frame.dt);

      if (currentRound.phase === "hiding") {
        const pos = activeLease?.getPosition();
        const distToTarget = pos
          ? Math.hypot(pos.x - currentRound.targetWorldX, pos.z - currentRound.targetWorldZ)
          : Number.POSITIVE_INFINITY;
        const distToPlayer = pos
          ? Math.hypot(pos.x - frame.playerX, pos.z - frame.playerZ)
          : Number.POSITIVE_INFINITY;

        if (
          distToTarget <= 1.2 ||
          (currentRound.phaseElapsedSec >= HIDE_SEEK_HIDE_SETTLE_SEC && distToPlayer >= HIDE_SETTLE_PLAYER_MIN_DIST) ||
          currentRound.phaseElapsedSec >= HIDE_SEEK_MAX_HIDE_WAIT_SEC
        ) {
          settleIntoHiding(frame.playerX, frame.playerZ);
        }
        return;
      }

      if (currentRound.phase === "seeking") {
        sitRefreshElapsed += frame.dt;
        if (sitRefreshElapsed >= SIT_REFRESH_INTERVAL_SEC && activeLease?.active) {
          sitRefreshElapsed = 0;
          activeLease.emote("sit", 8);
        }

        const pos = activeLease?.getPosition();
        const hx = pos?.x ?? currentRound.targetWorldX;
        const hz = pos?.z ?? currentRound.targetWorldZ;
        const playerDist = Math.hypot(frame.playerX - hx, frame.playerZ - hz);

        if (playerDist <= HIDE_SEEK_AUTO_FIND_RADIUS) {
          handleFound(frame.playerX, frame.playerZ);
          return;
        }

        if (playerDist <= GIGGLE_REVEAL_RADIUS && !currentRound.giggleShown && activeLease?.active) {
          currentRound = markHideSeekGiggleShown(currentRound);
          activeLease.setLabelHidden(false);
          activeLease.speak(
            pickHideSeekLine(HIDE_SEEK_GIGGLE_LINES, currentRound.roundNumber, ctx.getLocale()),
            3.0,
          );
        }
        return;
      }

      if (currentRound.phase === "found" && currentRound.phaseElapsedSec >= HIDE_SEEK_CELEBRATE_SEC) {
        clearRound(true);
      }
    },
    onCommand(command, payload) {
      const coords =
        payload && typeof payload === "object" && "playerX" in payload && "playerZ" in payload
          ? (payload as { readonly playerX: number; readonly playerZ: number })
          : { playerX: signWorldX, playerZ: signWorldZ };
      if (command === "start") {
        startRound(coords.playerX, coords.playerZ);
      } else if (command === "found") {
        handleFound(coords.playerX, coords.playerZ);
      } else if (command === "cancel") {
        clearRound(true);
      } else if (command === "world-leave") {
        clearRound(true, true);
      }
    },
    dispose() {
      clearRound(true, true);
      props.dispose();
    },
  };
}

function HideSeekOverlay({ session, ctx, onClose }: WorldActivityOverlayProps) {
  const foundTotal = ctx.storage.getRecord(HIDE_SEEK_RECORD_ID);
  const isSeeking = currentRound.phase === "seeking" || currentRound.phase === "hiding";
  const payload = session.payload as { readonly mode?: string } | undefined;
  const noPartner = payload?.mode === "no-partner" && !isSeeking;
  return (
    <div
      className="the-world-hide-seek-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <HideSeekCard
        round={currentRound}
        foundTotal={foundTotal}
        noPartner={noPartner}
        locale={ctx.locale}
        onContinue={onClose}
        onCancelRound={
          isSeeking
            ? () => {
                ctx.sendEngineCommand("cancel");
                onClose();
              }
            : undefined
        }
        onPlayAgain={
          !isSeeking
            ? () => {
                ctx.sendEngineCommand("start", {
                  playerX: ctx.playerX,
                  playerZ: ctx.playerZ,
                });
                onClose();
              }
            : undefined
        }
      />
    </div>
  );
}

export const sunflowerHideSeekActivity: WorldActivityDefinition = {
  id: HIDE_SEEK_ACTIVITY_ID,
  spots: [
    {
      id: SUNFLOWER_HIDE_SEEK_START.id,
      regionId: SUNFLOWER_HIDE_SEEK_START.regionId,
      lx: SUNFLOWER_HIDE_SEEK_START.lx,
      lz: SUNFLOWER_HIDE_SEEK_START.lz,
      radius: SUNFLOWER_HIDE_SEEK_START.radius,
      prompt: {
        ko: SUNFLOWER_HIDE_SEEK_START.prompt.ko,
        en: SUNFLOWER_HIDE_SEEK_START.prompt.en,
      },
      icon: "sun",
      tone: "amber",
      priority: "facility",
    },
  ],
  getDynamicSpots() {
    return dynamicFindSpotCache;
  },
  createStage: createHideSeekStage,
  onInteract(spot, ctx) {
    if (spot.spot.id === HIDE_SEEK_FIND_SPOT_ID) {
      ctx.sendEngineCommand("found", {
        playerX: ctx.playerX,
        playerZ: ctx.playerZ,
      });
      return;
    }

    if (currentRound.phase === "seeking" || currentRound.phase === "hiding") {
      ctx.openOverlay({ mode: "hint" });
      return;
    }

    const farm = REGION_PLACEMENTS.sunflower;
    const signX = farm.x + SUNFLOWER_HIDE_SEEK_START.lx;
    const signZ = farm.z + SUNFLOWER_HIDE_SEEK_START.lz;
    const hasPartner = ctx.restingMonggles.some(
      (m) =>
        m.leasedByActivityId === null &&
        (!m.isCompanion || Math.hypot(m.x - signX, m.z - signZ) <= FARM_COMPANION_NEAR_DIST),
    );
    if (!hasPartner) {
      ctx.openOverlay({ mode: "no-partner" });
      return;
    }

    ctx.sendEngineCommand("start", {
      playerX: ctx.playerX,
      playerZ: ctx.playerZ,
    });
    if (currentRound.phase !== "idle") {
      ctx.openOverlay({ mode: "hint" });
    }
  },
  Overlay: HideSeekOverlay,
};
