import type { WorldActivityDefinition } from "../activity-contract.js";
import { GLIDE_COPY } from "./glide-copy.js";
import { GLIDE_ID, GLIDE_RIDE_ID, TOWER_SPOT } from "./glide-courses.js";
import { engine, flight, startGlide, stopGlide } from "./glide-session.js";
import { createGlideStage } from "./glide-stage.js";

const [first, second, third] = GLIDE_COPY.goals;

/** 서쪽 벼랑의 활공대에서 뛰어내려 바람 고리를 지나 과녁에 내려앉는 3단계 도전. */
export const canyonGlideActivity: WorldActivityDefinition = {
  id: GLIDE_ID,
  spots: [{
    id: `${GLIDE_ID}:tower`, regionId: "canyon", lx: TOWER_SPOT.x, lz: TOWER_SPOT.z, radius: 3.4,
    prompt: GLIDE_COPY.prompt, icon: "flag", tone: "amber", priority: "facility",
  }],
  challenge: {
    name: GLIDE_COPY.name,
    icon: "flag",
    controls: GLIDE_COPY.controls,
    // 비는 스테이지가 직접 그린다. 틀의 비를 켜면 제독이 날개 아래에서 우산을 편다.
    tiers: [first, second, { ...third, atmosphere: { time: "sunset", fog: 0.2 } }],
    start: startGlide,
    stop: stopGlide,
  },
  createStage(ctx) {
    engine.current = ctx;
    const stage = createGlideStage(ctx, flight, { thunder: () => ctx.playSfx("drum") });
    return {
      ...stage,
      dispose() {
        if (engine.current === ctx) engine.current = null;
        flight.course = flight.state = null;
        stage.dispose?.();
      },
    };
  },
  onInteract(_spot, ctx) {
    if (ctx.activeRideId === GLIDE_RIDE_ID) ctx.stopRide();
    else ctx.challenge.open();
  },
};
