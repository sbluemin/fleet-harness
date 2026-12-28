/**
 * 고산 눈썰매 활동 정의(`alpine-sled`).
 *
 * - 정상의 도전 비석(`alpine-sled:challenge`)에서는 3단계 도전을 고른다(`challenge-*.ts`).
 * - 정상 출발대(`alpine-sled:summit`)와 대피소 출발대(`alpine-sled:shelter`) 두 곳에서 눈썰매를 탈 수 있다.
 * - `WorldRideHandle`을 통해 이동과 동적 추격 카메라를 구동하며, 주행 중에는 오버레이를 열지 않는다.
 * - 완주 시 `sled:best`, `sled:runs`, 출발지·코스별 최고 시간(`sled:<route>_best_ds`)을
 *   공용 저장 델타 API(`storage.mutate`)로 기록한다.
 */

import type { WorldActivityRecordOp } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type {
  WorldActivityActionContext,
  WorldActivityDefinition,
  WorldRideHandle,
} from "../activity-contract.js";
import { CHALLENGE_SPOT_PROMPT } from "./challenge-copy.js";
import { CHALLENGE_MONUMENT, SLED_CHALLENGE_SPOT_ID } from "./challenge-course.js";
import { CHALLENGE_RIDE_ID, challengeVisual, createSledChallenge } from "./challenge-run.js";
import { createChallengeStage } from "./challenge-stage.js";
import {
  SLED_RIDE_BANNER_FALLBACK,
  SLED_SPOT_SHELTER_PROMPT,
  SLED_SPOT_SUMMIT_PROMPT,
  SLED_UI_COPY,
  formatSledBannerText,
} from "./sled-copy.js";
import {
  ALPINE_SLED_ACTIVITY_ID,
  ALPINE_SLED_RIDE_ID,
  SLED_RECORD_BEST_SCORE,
  SLED_RECORD_RUNS,
  SLED_ROUTES,
  SLED_SHELTER_DOCK,
  SLED_SHELTER_SPOT_ID,
  SLED_SUMMIT_DOCK,
  SLED_SUMMIT_SPOT_ID,
  type SledRouteId,
} from "./sled-courses.js";
import { createSledSimulation, type SledFinishSummary } from "./sled-physics.js";
import { createAlpineSledOverlay, type SledOverlayPayload } from "./sled-overlay.js";
import { createAlpineSledStage, type SledStageRideVisualState } from "./sled-stage.js";

const rideVisual: SledStageRideVisualState = {
  active: false,
  pose: null,
  braking: false,
  carvingIntensity: 0,
  speed: 0,
};

let activeRunToken = 0;
let engineReducedMotion = false;
let engineBurst: ((x: number, y: number, z: number, colorHex: number, count?: number) => void) | null = null;
let engineEmote: ((emote: "cheer" | "wave" | "clap" | "twirl" | "stardust" | "sit") => void) | null = null;
let lastRideEnvIsWalkable: ((x: number, z: number, radius?: number) => boolean) | null = null;

function persistFinishSummary(summary: SledFinishSummary, ctx: WorldActivityActionContext): boolean {
  const route = SLED_ROUTES[summary.routeId];
  const elapsedDs = Math.max(1, Math.min(999_999, Math.round(summary.elapsedSec * 10)));
  const prevBestDs = ctx.storage.getRecord(route.bestRecordKey);
  const isNewBest = prevBestDs === 0 || elapsedDs < prevBestDs;

  const recordOps: WorldActivityRecordOp[] = [
    { id: SLED_RECORD_BEST_SCORE, mode: "max", value: summary.score },
    { id: SLED_RECORD_RUNS, mode: "add", value: 1 },
  ];
  if (isNewBest) {
    recordOps.push({ id: route.bestRecordKey, mode: "set", value: elapsedDs });
  }
  void ctx.storage.mutate({ recordOps });
  return isNewBest;
}

function launchSledRide(routeId: SledRouteId, ctx: WorldActivityActionContext): void {
  const sim = createSledSimulation(routeId);
  const myToken = ++activeRunToken;
  let finishOverlayOpened = false;
  let postFinishGlideSec = 0;
  let pendingFinishPayload: SledOverlayPayload | null = null;

  const ride: WorldRideHandle = {
    id: ALPINE_SLED_RIDE_ID,
    bannerLabel: SLED_RIDE_BANNER_FALLBACK,
    getBannerText() {
      const snap = sim.snapshot;
      return formatSledBannerText(snap.speed, {
        nearFork: snap.nearFork,
        onChute: snap.mode === "chute",
        stopped: snap.stopped,
      });
    },
    step(input, env) {
      lastRideEnvIsWalkable = (x, z, r) => env.isWalkable(x, z, r);
      const { pose, events } = sim.step(input, env, engineReducedMotion);
      if (activeRunToken === myToken) {
        rideVisual.active = true;
        rideVisual.pose = pose;
        rideVisual.braking = events.braking;
        rideVisual.carvingIntensity = events.carvingIntensity;
        rideVisual.speed = pose.speed;
      }

      if (events.hopped) {
        ctx.playSfx("pop");
      }
      if (events.landedHop && !engineReducedMotion) {
        engineBurst?.(pose.x, pose.y + 0.1, pose.z, 0xf6fbff, 8);
      }
      if (events.passedGateId) {
        ctx.playSfx("chime");
        if (!engineReducedMotion) {
          engineBurst?.(pose.x, pose.y + 0.5, pose.z, 0x7fd4ff, 6);
        }
      }
      if (events.enteredChute) {
        ctx.playSfx("sparkle");
        ctx.pushToast(SLED_UI_COPY.toastForkChute);
        if (!engineReducedMotion) {
          engineBurst?.(pose.x, pose.y + 0.5, pose.z, 0xf2b632, 12);
        }
      } else if (events.passedMainFork) {
        ctx.pushToast(SLED_UI_COPY.toastForkTrail);
      }
      if (events.finishedNow) {
        const finishedSummary = events.finishedNow;
        ctx.playSfx("cheer");
        engineEmote?.("cheer");
        if (!engineReducedMotion) {
          engineBurst?.(pose.x, pose.y + 0.8, pose.z, 0xf7c52b, 16);
        }
        ctx.pushToast(
          finishedSummary.trackEndedOn === "chute"
            ? SLED_UI_COPY.toastFinishChute
            : SLED_UI_COPY.toastFinishTrail,
        );
        const isNewBest = persistFinishSummary(finishedSummary, ctx);
        // 감속이 마무리된 직후 도착 결과 카드를 열어 '다른 길 도전' 또는 '여기서 내리기'를 고르게 한다.
        finishOverlayOpened = false;
        postFinishGlideSec = 0;
        pendingFinishPayload = { mode: "finish", summary: finishedSummary, isNewBest };
      }

      if (sim.snapshot.finished && pendingFinishPayload && !finishOverlayOpened) {
        postFinishGlideSec += input.dt;
        if (pose.speed <= 0.35 || postFinishGlideSec >= 1.1) {
          finishOverlayOpened = true;
          const payload = pendingFinishPayload;
          pendingFinishPayload = null;
          ctx.openOverlay(payload);
        }
      }

      return pose;
    },
    onDismount() {
      const wasStoppedMidRun = !sim.snapshot.finished && sim.snapshot.stopped;
      if (activeRunToken === myToken) {
        rideVisual.active = false;
        rideVisual.pose = null;
        rideVisual.braking = false;
        rideVisual.carvingIntensity = 0;
        rideVisual.speed = 0;
      }
      pendingFinishPayload = null;
      if (wasStoppedMidRun && activeRunToken === myToken) {
        ctx.pushToast(SLED_UI_COPY.toastStopped);
      }
      const envProbe = lastRideEnvIsWalkable ? { isWalkable: lastRideEnvIsWalkable } : undefined;
      return sim.computeSafeDismount(envProbe);
    },
  };

  const started = ctx.startRide(ride);
  if (started) {
    rideVisual.active = true;
    rideVisual.pose = sim.snapshot.pose;
    rideVisual.braking = false;
    rideVisual.carvingIntensity = 0;
    rideVisual.speed = sim.snapshot.speed;
    ctx.playSfx("cheer");
  } else if (activeRunToken === myToken) {
    rideVisual.active = false;
    rideVisual.pose = null;
  }
}

const AlpineSledOverlay = createAlpineSledOverlay({
  onLaunchRoute: launchSledRide,
});

export const alpineSledActivity: WorldActivityDefinition = {
  id: ALPINE_SLED_ACTIVITY_ID,
  challenge: createSledChallenge({
    isReducedMotion: () => engineReducedMotion,
    burst: (x, y, z, colorHex, count) => {
      if (!engineReducedMotion) engineBurst?.(x, y, z, colorHex, count);
    },
    cheer: () => engineEmote?.("cheer"),
  }),
  spots: [
    {
      id: SLED_CHALLENGE_SPOT_ID,
      regionId: "alpine",
      lx: CHALLENGE_MONUMENT.x,
      lz: CHALLENGE_MONUMENT.z,
      radius: 3.6,
      prompt: CHALLENGE_SPOT_PROMPT,
      icon: "trophy",
      tone: "amber",
      priority: "facility",
    },
    {
      id: SLED_SUMMIT_SPOT_ID,
      regionId: "alpine",
      lx: SLED_SUMMIT_DOCK.x,
      lz: SLED_SUMMIT_DOCK.z,
      radius: 3.4,
      prompt: SLED_SPOT_SUMMIT_PROMPT,
      icon: "snow",
      tone: "cerulean",
      priority: "facility",
    },
    {
      id: SLED_SHELTER_SPOT_ID,
      regionId: "alpine",
      lx: SLED_SHELTER_DOCK.x,
      lz: SLED_SHELTER_DOCK.z,
      radius: 3.6,
      prompt: SLED_SPOT_SHELTER_PROMPT,
      icon: "snow",
      tone: "rose",
      priority: "facility",
    },
  ],
  createStage(ctx) {
    engineReducedMotion = ctx.isReducedMotion();
    engineBurst = (x, y, z, colorHex, count) => ctx.spawnBurst(x, y, z, colorHex, count);
    engineEmote = (emote) => ctx.triggerPlayerEmote(emote);
    const stage = createAlpineSledStage(ctx, rideVisual, challengeVisual);
    const challenge = createChallengeStage(ctx, challengeVisual);
    stage.root.add(challenge.root);
    return {
      ...stage,
      update(frame) {
        engineReducedMotion = ctx.isReducedMotion();
        stage.update?.(frame);
        challenge.update(frame);
      },
      dispose() {
        engineBurst = null;
        engineEmote = null;
        lastRideEnvIsWalkable = null;
        rideVisual.active = false;
        rideVisual.pose = null;
        challengeVisual.sim = null;
        challengeVisual.pose = null;
        challenge.dispose();
        stage.dispose?.();
      },
    };
  },
  onInteract(spot, ctx) {
    if (ctx.activeRideId === ALPINE_SLED_RIDE_ID || ctx.activeRideId === CHALLENGE_RIDE_ID) {
      ctx.stopRide();
      return;
    }
    if (spot.spot.id === SLED_CHALLENGE_SPOT_ID) {
      ctx.challenge.open();
      return;
    }
    const launch = spot.spot.id === SLED_SHELTER_SPOT_ID ? "shelter" : "summit";
    const payload: SledOverlayPayload = { mode: "launch", launch };
    ctx.openOverlay(payload);
  },
  Overlay: AlpineSledOverlay,
};
