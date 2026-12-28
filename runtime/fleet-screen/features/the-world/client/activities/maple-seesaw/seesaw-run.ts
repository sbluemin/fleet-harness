import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import {
  selectNearbyCompanions, type WorldActivityCompanionNeed, type WorldActivityEngineContext, type WorldCameraOverrideSpec,
  type WorldMonggleLease, type WorldMonggleSeatPose, type WorldRideHandle, type WorldRidePose,
} from "../activity-contract.js";
import { partnerLine, SEESAW_COPY } from "./seesaw-copy.js";
import { ADMIRAL_YAW, ORIGIN, PARTNER_YAW, toWorld } from "./seesaw-place.js";
import { createSeesawSim, type Jumper, PAD_X, type SeesawResult, type SeesawSim } from "./seesaw-sim.js";
import { padY, type createSeesawStage } from "./seesaw-stage.js";

export const SEESAW_COMPANIONS: WorldActivityCompanionNeed = { min: 1, radius: 14 };
export const SEESAW_RIDE_ID = "maple-seesaw";
const STEP_ON_SEC = 0.95;
const FALL_SEC = 1.1;
/** 틀이 카메라 위치만 이 속도로 따라붙게 하므로, 빠르게 솟을 때는 그만큼 앞서 준다. */
const CAMERA_CHASE = 8;
/** 왼쪽 목록에 가리지 않도록 널을 화면 가운데보다 조금 오른쪽에 둔다. */
const FRAME_SHIFT = -1.15;
const CHEER_SEATS = [[2.75, -3.9], [3.6, -3.75], [4.45, -3.7]] as const;

/** 진행과 결과를 바깥에 알리는 곳은 여기 하나다. */
export interface SeesawHost {
  progress(sim: SeesawSim): void;
  finish(result: SeesawResult): void;
  abandon(): void;
}

interface Point { readonly x: number; readonly y: number; readonly z: number }

const ease = (t: number): number => t * t * (3 - 2 * t);
/** 두 바퀴 도는 묘기. 끝에서 정면으로 돌아온다. */
const spinYaw = (spin: number): number => ease(spin) * Math.PI * 4;

function hop(from: Point, to: Point, t: number, lift: number): Point {
  const k = ease(t);
  return {
    x: from.x + (to.x - from.x) * k,
    y: from.y + (to.y - from.y) * k + Math.sin(t * Math.PI) * lift,
    z: from.z + (to.z - from.z) * k,
  };
}

export function createSeesawRuns(ctx: WorldActivityEngineContext, stage: ReturnType<typeof createSeesawStage>) {
  let stop: (() => void) | null = null;
  let runs = 0;

  function start(tier: WorldChallengeTier, player: { x: number; z: number }, host: SeesawHost): boolean {
    // 바로 다시 할 때는 아직 널 위에 서 있다.
    stop?.();
    const here = selectNearbyCompanions(
      ctx.getRestingMonggles({ nearX: player.x, nearZ: player.z, includeCompanions: true, includeLeased: false }),
      SEESAW_COMPANIONS,
    );
    const partner = here[0];
    if (!partner) return false;

    runs += 1;
    const sim = createSeesawSim(tier, runs * 13 + Math.floor(player.x * 100));
    const locale = ctx.getLocale();
    let lease: WorldMonggleLease | null = null;
    let clock = 0;
    let phase: "climb" | "play" | "rest" | "fall" = "climb";
    let fallFrom: Point | null = null;
    let result: SeesawResult | null = null;
    let lines = 0;
    let trailIn = 0;
    const from: Point = { x: player.x, y: ctx.getGroundHeight(player.x, player.z), z: player.z };
    const partnerFrom: Point = { x: partner.x, y: ctx.getGroundHeight(partner.x, partner.z), z: partner.z };

    lease = ctx.borrowMonggle(partner.id, {
      includeCompanions: true,
      onRevoked: (_id, reason) => {
        lease = null;
        if (phase === "fall") return;
        // 결과를 보는 중이면 제독은 그대로 서 있고 사령관만 떠난다.
        if (phase === "rest") return;
        fallFrom = phase === "climb" ? hop(from, place("admiral"), Math.min(1, clock / STEP_ON_SEC), 1.3) : place("admiral");
        phase = "fall";
        clock = 0;
        host.abandon();
        if (reason === "duty") ctx.pushToast(SEESAW_COPY.revoked);
      },
    });
    if (!lease) return false;

    // 함께 온 나머지 사령관은 방석 곁에서 응원한다.
    const fans: WorldMonggleLease[] = [];
    for (const [i, seat] of CHEER_SEATS.entries()) {
      const other = here[i + 1];
      const fan = other && ctx.borrowMonggle(other.id, { includeCompanions: true });
      if (!fan) continue;
      const spot = toWorld(seat[0], seat[1]);
      const face = toWorld(0, 0);
      fan.moveTo(spot.x, spot.z, { faceX: face.x, faceZ: face.z });
      fans.push(fan);
    }

    function place(who: Jumper): Point {
      const body = who === "admiral" ? sim.admiral : sim.commander;
      const board = padY(body.x, sim.tilt);
      const flying = sim.flyer === who && !sim.ended;
      const y = flying ? Math.max(body.y, board) : board;
      const at = toWorld(body.x);
      return { x: at.x, y: ORIGIN.y + y, z: at.z };
    }

    function partnerPose(): WorldMonggleSeatPose | null {
      if (phase === "fall") return null;
      if (phase === "climb") {
        const at = hop(partnerFrom, place("commander"), Math.min(1, clock / STEP_ON_SEC), 1.3);
        return { ...at, yaw: PARTNER_YAW, pose: "idle" };
      }
      const { spin } = sim.commander;
      return {
        ...place("commander"), yaw: PARTNER_YAW - spinYaw(spin), roll: Math.sin(spin * Math.PI) * 0.5,
        pose: result?.success ? "cheer" : "idle",
      };
    }

    function aim(): void {
      const high = sim.ended ? 0 : sim.flyer === "admiral" ? sim.admiral.y : sim.commander.y;
      const body = sim.flyer === "admiral" ? sim.admiral : sim.commander;
      const vy = phase === "play" && !sim.ended ? body.vy : 0;
      const over = Math.max(0, high - 2.6);
      const rise = (over * over) / (over + 0.9);
      const look = 2.1 + rise + Math.max(-1.2, Math.min(1.6, vy * 0.05)) * Math.min(1, over / 3);
      const lead = ctx.isReducedMotion() ? 0 : ((over / (over + 0.9)) * vy) / CAMERA_CHASE;
      const side = body.x * 0.3 * Math.min(1, over / 6);
      const eye = toWorld(FRAME_SHIFT + 1.4 + side, 12.6 + Math.min(3.4, over * 0.11));
      const gaze = toWorld(FRAME_SHIFT + side, 0);
      const spec: WorldCameraOverrideSpec = {
        id: SEESAW_RIDE_ID,
        posX: eye.x, posY: ORIGIN.y + look + 1.5 - Math.min(1.7, over * 0.09) + lead, posZ: eye.z,
        lookAtX: gaze.x, lookAtY: ORIGIN.y + look, lookAtZ: gaze.z,
        fov: 42 + Math.min(8, over * 0.25),
      };
      ctx.setCameraOverride(spec);
    }

    function celebrate(done: SeesawResult): void {
      ctx.playSfx(done.success ? "cheer" : "pop");
      lease?.speak(partnerLine(done.success ? "win" : "lose", 0, locale), 2.6);
      if (!done.success) return;
      ctx.triggerPlayerEmote("cheer");
      lease?.emote("cheer", 2.4);
      for (const fan of fans) fan.emote("cheer", 2.4);
      for (const who of ["admiral", "commander"] as const) {
        const at = place(who);
        ctx.spawnBurst(at.x, at.y + 1, at.z, 0xffc84a, 12 + tier * 8);
        ctx.spawnBurst(at.x, at.y + 1.6, at.z, 0xf0592b, 8 + tier * 6);
      }
    }

    function play(input: { dt: number; turn: number; forward: number; actionEdge: boolean }): void {
      for (const event of sim.step({ dt: input.dt, steer: input.turn, beat: input.actionEdge, trick: input.forward > 0 })) {
        if (event.kind === "beat") {
          const at = toWorld(event.by === "admiral" ? -PAD_X : PAD_X);
          const local = event.by === "admiral" ? -PAD_X : PAD_X;
          stage.showGrade(event.grade, local, 0.8);
          ctx.playSfx("drum");
          if (event.grade !== "good") ctx.playSfx(event.grade === "perfect" ? "chime" : "pop");
          const color = event.grade === "perfect" ? 0xffd24d : event.grade === "good" ? 0xf08a3c : 0x9a8b96;
          ctx.spawnBurst(at.x, ORIGIN.y + 0.5, at.z, color, event.grade === "perfect" ? 8 + Math.floor(sim.flow) * 2 : 6);
          lines += 1;
          if (event.grade === "miss") lease?.speak(partnerLine("miss", lines, locale), 1.6);
          else if (event.grade === "perfect" && lines % 5 === 0) lease?.speak(partnerLine("perfect", lines / 5, locale), 1.8);
        } else if (event.kind === "lantern") {
          const at = toWorld(event.x);
          ctx.playSfx("sparkle");
          ctx.spawnBurst(at.x, ORIGIN.y + event.y, at.z, 0xffb347, 10);
        } else if (event.kind === "trick") {
          const at = place(event.by);
          ctx.spawnBurst(at.x, at.y + 0.6, at.z, 0xff7a4a, 9);
          if (event.by === "commander") lease?.emote("cheer", 0.6);
        } else if (event.kind === "end") {
          result = event.result;
          celebrate(event.result);
        }
      }
      // 호흡이 쌓일수록 솟는 자취가 길고 밝아진다.
      trailIn -= input.dt;
      if (!sim.ended && trailIn <= 0 && sim.flow >= 2 && !ctx.isReducedMotion()) {
        trailIn = Math.max(0.03, 0.12 - sim.flow * 0.008);
        const at = place(sim.flyer);
        ctx.spawnTrailSparkle(at.x, at.y + 0.3, at.z, sim.flow >= 8 ? 0xfff0b0 : sim.flow >= 5 ? 0xffb84a : 0xff7a3c, 0.5 + sim.flow * 0.05, sim.flow >= 8);
      }
    }

    const ride: WorldRideHandle = {
      id: SEESAW_RIDE_ID,
      bannerLabel: SEESAW_COPY.leave,
      step(input): WorldRidePose | null {
        clock += input.dt;
        if (phase === "climb" && clock >= STEP_ON_SEC) phase = "play";
        else if (phase === "play") {
          play(input);
          host.progress(sim);
        }
        aim();
        if (phase === "fall") {
          const t = clock / FALL_SEC;
          if (t >= 1) return null;
          const exit = toWorld(-PAD_X, 1.7);
          const at = hop(fallFrom!, { x: exit.x, y: ORIGIN.y, z: exit.z }, t, 0.3);
          return { ...at, yaw: ADMIRAL_YAW, speed: 0, playerPose: "idle", airborne: true };
        }
        if (phase === "play" && sim.done) {
          phase = "rest";
          if (result) host.finish(result);
        }
        const at = phase === "climb" ? hop(from, place("admiral"), Math.min(1, clock / STEP_ON_SEC), 1.3) : place("admiral");
        const { spin } = sim.admiral;
        return {
          ...at, yaw: ADMIRAL_YAW + spinYaw(spin), roll: Math.sin(spin * Math.PI) * -0.5, speed: 0, playerPose: "idle",
          airborne: phase === "climb" || (sim.flyer === "admiral" && !sim.ended),
        };
      },
      onDismount() {
        stop = null;
        ctx.setCameraOverride(null);
        stage.end();
        lease?.release();
        lease = null;
        for (const fan of fans) fan.release();
        return { ...toWorld(-PAD_X, 1.7), yaw: ADMIRAL_YAW };
      },
    };

    const mounted = lease.attach(partnerPose, { exit: () => toWorld(PAD_X, 1.7) });
    if (!mounted || !ctx.startRide(ride)) {
      lease?.release();
      for (const fan of fans) fan.release();
      return false;
    }
    stage.begin(sim);
    stop = () => ctx.stopRide();
    lease.speak(partnerLine("start", runs, locale), 2.2);
    ctx.playSfx("select");
    return true;
  }

  return { start, stop: () => stop?.() };
}
