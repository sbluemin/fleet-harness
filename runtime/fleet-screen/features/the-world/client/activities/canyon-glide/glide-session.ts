/**
 * 활공 한 번의 시작과 끝. 공용 도전 틀(단계·진행·결과)을 부르는 곳은 이 파일뿐이다.
 */
import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type { WorldActivityActionContext, WorldActivityEngineContext, WorldRideHandle } from "../activity-contract.js";
import { createGlideCamera } from "./glide-camera.js";
import { GLIDE_COPY, progressOf, resultOf } from "./glide-copy.js";
import { GLIDE_COURSES, GLIDE_RIDE_ID, TOWER_SPOT } from "./glide-courses.js";
import { createGlideState, stepGlide } from "./glide-sim.js";
import type { GlideFlight } from "./glide-stage.js";

export const flight: GlideFlight = { course: null, state: null };
/** 화면에 붙어 있는 동안의 엔진. 스테이지가 만들어질 때 채운다. */
export const engine: { current: WorldActivityEngineContext | null } = { current: null };

/** 착지나 충돌을 눈으로 본 뒤 결과 화면을 연다. */
const RESULT_SEC = 1.3;
/** 활공대 발치로 돌아왔을 때 골짜기를 바라보는 방위. */
const TOWER_LOOK = 0.9;

export function stopGlide(): void {
  if (flight.state) engine.current?.stopRide();
}

export function startGlide(tier: WorldChallengeTier, ctx: WorldActivityActionContext): boolean {
  const course = GLIDE_COURSES[tier];
  const s = createGlideState(course);
  const { x: ox, z: oz } = REGION_PLACEMENTS.canyon;
  const camera = createGlideCamera(ox, oz);
  let touched = false;
  let reported = false;

  const ride: WorldRideHandle = {
    id: GLIDE_RIDE_ID,
    bannerLabel: GLIDE_COPY.riding,
    step(input) {
      const host = engine.current;
      const reduced = host?.isReducedMotion() ?? false;
      stepGlide(s, course, { headwind: ctx.challenge.headwind, forward: input.forward, turn: input.turn, brake: input.action }, input.dt);
      const x = ox + s.x;
      const z = oz + s.z;
      const burst = (rise: number, color: number, count: number): void => {
        if (!reduced) host?.spawnBurst(x, s.y + rise, z, color, count);
      };
      if (s.hit) {
        const { state } = s.hit;
        ctx.playSfx(state === "passed" ? "chime" : state === "shocked" ? "drum" : "select");
        if (state !== "missed") burst(1, state === "passed" ? 0xffdf7e : 0xc79bff, 14);
      }
      if (s.bumped) {
        ctx.playSfx("drum");
        burst(1, 0xd98a5a, 12);
      }
      if (s.outcome && !touched) {
        touched = true;
        const { success, failure } = s.outcome;
        ctx.playSfx(success ? "cheer" : failure === "water" ? "splash" : "pop");
        burst(0.6, success ? 0xffd35c : 0xbfe6ee, 22);
      }
      if (!reported) ctx.challenge.progress(progressOf(course, s));
      if (s.outcome && s.after > RESULT_SEC && !reported) {
        reported = true;
        ctx.challenge.finish(resultOf(course, s.outcome));
      }
      camera.update(s, input.dt, reduced);
      host?.setCameraOverride(camera.spec);
      return {
        x, y: s.y, z, yaw: s.yaw, speed: s.speed,
        // 손잡이에 매달려 앞으로 엎드린 자세. 내려앉으면 일어선다.
        pitch: s.outcome ? 0 : 0.5 - s.slope * 0.5,
        roll: s.bank * (reduced ? 0.36 : 0.9),
        playerPose: s.landed ? "idle" : "fly",
        airborne: !s.landed,
      };
    },
    onDismount() {
      engine.current?.setCameraOverride(null);
      if (flight.state === s) flight.course = flight.state = null;
      const stay = s.outcome?.miss != null;
      const at = stay ? course.target.exit : TOWER_SPOT;
      return { x: ox + at.x, z: oz + at.z, yaw: stay ? s.yaw : TOWER_LOOK };
    },
  };

  if (!ctx.startRide(ride)) return false;
  flight.course = course;
  flight.state = s;
  ctx.playSfx("select");
  return true;
}
