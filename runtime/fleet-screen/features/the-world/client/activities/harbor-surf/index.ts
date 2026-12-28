/** 외항 파도타기. 부두 끝 서핑 오두막에서 시작해 먼바다에서 항구로 파도를 타고 돌아온다. */

import type {
  WorldActivityActionContext, WorldActivityDefinition, WorldChallengeProgress, WorldChallengeTierSpec, WorldRideHandle,
} from "../activity-contract.js";
import { FINISH_X, HARBOR_SURF_ID, HARBOR_SURF_RIDE_ID, SHACK_SPOT, type SurfTier } from "./surf-course.js";
import { SURF_COPY, surfFailHint, surfGoal, surfPerfectGoal } from "./surf-copy.js";
import { createSurfState, stepSurf, surfPerfectOpen, type SurfEvent, type SurfState } from "./surf-ride.js";
import { createSurfStage, type SurfStage3D } from "./surf-stage.js";

/** 도착하거나 넘어진 장면을 잠깐 보여 준 뒤 결과를 연다. */
const RESULT_DELAY_SEC = 1.5;

let stage: SurfStage3D | null = null;

function progress(s: SurfState): WorldChallengeProgress {
  const { need, gates, tier } = s.stage;
  const tricks = Math.min(s.tricks, 99_999);
  return {
    goal: {
      ko: need.tricks ? `묘기 ${tricks}/${need.tricks}점 · 부표 ${need.gates}곳 이상` : `부표 ${need.gates}곳 이상 통과`,
      en: need.tricks ? `Tricks ${tricks}/${need.tricks} · pass ${need.gates}+ gates` : `Pass ${need.gates}+ gates`,
    },
    elapsed: s.seconds,
    lives: { left: Math.max(0, s.hearts), max: 3 },
    count: { value: s.gates, max: gates.length, label: SURF_COPY.gates },
    distance: Math.max(0, s.x - FINISH_X),
    ...(tier < 3 ? { perfect: surfPerfectOpen(s) } : {}),
  };
}

function start(tier: SurfTier, ctx: WorldActivityActionContext): boolean {
  const view = stage;
  if (!view) return false;
  const state = createSurfState(tier);
  const events: SurfEvent[] = [];
  let released = false;
  let reported = false;
  const ride: WorldRideHandle = {
    id: HARBOR_SURF_RIDE_ID,
    bannerLabel: SURF_COPY.controls,
    step(input) {
      events.length = 0;
      // 시작할 때 누르고 있던 Space로는 뛰지 않는다.
      if (!input.action) released = true;
      stepSurf(state, {
        turn: input.turn, forward: input.forward, jump: input.actionEdge && released, hold: input.action && released,
      }, input.dt, events);
      for (const event of events) view.react(state, event);
      const { result } = state;
      if (!result) ctx.challenge.progress(progress(state));
      else if (!reported && state.sinceEnd >= RESULT_DELAY_SEC) {
        reported = true;
        ctx.challenge.finish({
          success: result.success,
          perfect: tier < 3 && result.perfect,
          stats: [
            { label: SURF_COPY.gates, value: `${result.gates}/${state.stage.gates.length}` },
            { label: SURF_COPY.tricks, value: String(result.tricks) },
            { label: SURF_COPY.time, value: `${result.seconds.toFixed(1)}s` },
          ],
        });
        if (result.reason) ctx.pushToast(surfFailHint(result.reason));
      }
      return view.pose(state);
    },
    onDismount() {
      view.end();
      return { x: SHACK_SPOT.x, z: SHACK_SPOT.z, yaw: Math.PI };
    },
  };
  if (!ctx.startRide(ride)) return false;
  view.begin(state);
  return true;
}

const tier = (n: SurfTier): WorldChallengeTierSpec => ({
  goal: surfGoal(n), ...(n < 3 ? { perfect: surfPerfectGoal(n) } : {}),
});

export const harborSurfActivity: WorldActivityDefinition = {
  id: HARBOR_SURF_ID,
  challenge: {
    name: SURF_COPY.title,
    icon: "flag",
    controls: SURF_COPY.controls,
    tiers: [tier(1), tier(2), tier(3)],
    start,
    stop: () => stage?.end(),
  },
  spots: [{
    id: "harbor-surf:shack", x: SHACK_SPOT.x, z: SHACK_SPOT.z, radius: 3.6,
    prompt: SURF_COPY.prompt, icon: "flag", tone: "cerulean", priority: "facility",
  }],
  createStage(ctx) {
    const own = createSurfStage(ctx);
    stage = own;
    const { dispose } = own;
    own.dispose = () => {
      if (stage === own) stage = null;
      dispose?.();
    };
    return own;
  },
  onInteract(_spot, ctx) {
    ctx.challenge.open();
  },
};
