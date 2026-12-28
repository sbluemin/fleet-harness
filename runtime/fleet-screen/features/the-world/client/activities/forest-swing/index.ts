/**
 * 덩굴 그네(`forest-swing`). 고대 숲 돌문 서쪽에서 거목 사이의 덩굴을 갈아타며 종을 울리는 도전.
 *
 * 움직임은 `sim.ts`가 코스를 펼친 평면에서 계산하고, 여기서는 세계 좌표·카메라·소리·기록을 입힌다.
 */

import {
  SWING_MUSHROOM_TOP,
  SWING_START,
  SWING_START_MUSHROOM,
  swingLineAt,
} from "./place.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import type {
  WorldActivityActionContext,
  WorldActivityDefinition,
  WorldActivityEngineContext,
  WorldRideHandle,
} from "../activity-contract.js";
import { playMushroomBoing, playSwingBell, playVineGrab, playVineRelease, playVineSnap } from "./audio.js";
import { SWING_CONTROLS, SWING_NAME, SWING_PROMPT, SWING_TOAST, swingKeys, swingProgress, swingResult, swingTiers } from "./copy.js";
import { FOREST_SWING_ACTIVITY_ID, FOREST_SWING_RIDE_ID, SWING_STAGES } from "./course.js";
import { createSwingSim, type SwingSim } from "./sim.js";
import { createForestSwingStage, type SwingVisual } from "./stage.js";

const REGION = REGION_PLACEMENTS.forest;
const visual: SwingVisual = { sim: null, snappedNode: -1, rungStation: -1 };
let engine: WorldActivityEngineContext | null = null;

/** 출발 버섯은 코스 선 밖에 있어, 첫 발판으로 튕겨 오르는 동안만 선에서 벗어난 만큼을 더한다. */
const START_S = -(Math.hypot(SWING_START_MUSHROOM.x + 14, 2));
const startLine = swingLineAt(START_S);
const START_OFF = { x: SWING_START_MUSHROOM.x - startLine.x, z: SWING_START_MUSHROOM.z - startLine.z };

const line = { x: 0, z: 0, dx: 1, dz: 0 };
const camera = { s: 0, y: 0, ready: false };

/** 코스 왼쪽(남쪽)의 비워 둔 띠에서 옆모습으로 따라간다. 매달린 동안에는 덩굴의 흔들림을 덜 따라간다. */
function followCamera(sim: SwingSim, dt: number): void {
  if (!engine) return;
  const node = SWING_STAGES[sim.stage].nodes[sim.node]!;
  let s = sim.s;
  let y = sim.y;
  if (sim.mode === "vine" && node.type === "vine") {
    s = node.s + (sim.s - node.s) * 0.45;
    y = node.seatY + (sim.y - node.seatY) * 0.4;
  }
  const finale = sim.mode === "finale" || sim.mode === "done";
  s += finale ? 0 : 3.4;
  if (!camera.ready) {
    camera.s = s;
    camera.y = y;
    camera.ready = true;
  }
  const k = 1 - Math.exp(-dt * (sim.mode === "bounce" ? 5 : 3.4));
  camera.s += (s - camera.s) * k;
  camera.y += (y - camera.y) * k;
  // 크게 흔들려도 제독이 화면 밖으로 나가지 않게 묶는다.
  camera.s = Math.max(sim.s - 5, Math.min(sim.s + 5, camera.s));
  swingLineAt(camera.s, line);
  const back = finale ? 3.4 : 5.2;
  const side = finale ? 7.4 : 11.6;
  const x = REGION.x + line.x;
  const z = REGION.z + line.z;
  engine.setCameraOverride({
    id: FOREST_SWING_RIDE_ID,
    posX: x - line.dx * back + line.dz * side,
    posY: camera.y + (finale ? 2.6 : 3.4),
    posZ: z - line.dz * back - line.dx * side,
    lookAtX: x,
    lookAtY: camera.y + (finale ? 1.7 : 1.5),
    lookAtZ: z,
    fov: 47,
  });
}

function launch(tier: WorldChallengeTier, ctx: WorldActivityActionContext): boolean {
  const groundAt = (s: number): number => {
    const p = swingLineAt(s);
    return engine?.getGroundHeight(REGION.x + p.x, REGION.z + p.z) ?? 0;
  };
  const startY = groundAt(START_S) + SWING_MUSHROOM_TOP * 0.8;
  const sim = createSwingSim(tier, { s: START_S, y: startY }, groundAt);
  camera.ready = false;
  let told = false;
  const burst = (color: number, count: number, lift = 0.7): void => {
    if (!engine || engine.isReducedMotion()) return;
    swingLineAt(sim.s, line);
    engine.spawnBurst(REGION.x + line.x, sim.y + lift, REGION.z + line.z, color, count);
  };

  const ride: WorldRideHandle = {
    id: FOREST_SWING_RIDE_ID,
    getBannerText: () => swingKeys(sim),
    step(input) {
      const events = sim.step(input.dt, { push: Math.sign(input.forward), releaseEdge: input.actionEdge });
      if (events.grabbed) {
        playVineGrab(sim.chain);
        burst(events.grabbed === "glow" ? 0xbfe9ff : 0x9adf5c, Math.min(14, 4 + sim.chain * 2));
      }
      if (events.released) playVineRelease();
      if (events.snapped) {
        visual.snappedNode = sim.node;
        playVineSnap();
        burst(0xcfa762, 10, 2.4);
      }
      if (events.fell) {
        burst(0xffd6c8, 14, 0.2);
        if (!told && sim.falls <= SWING_STAGES[tier].leaves) {
          told = true;
          ctx.pushToast(SWING_TOAST.fell);
        }
      }
      if (events.boing) playMushroomBoing();
      if (events.rang) {
        visual.rungStation = tier + 1;
        playSwingBell(tier);
        burst([0xd9793f, 0xdfe8f2, 0xffc93c][tier - 1]!, 24, 2.4);
        engine?.triggerPlayerEmote("cheer");
      }
      // 결과가 떠 있는 동안에도 종 앞이나 버섯 위에 그대로 머문다.
      if (events.finished) ctx.challenge.finish(swingResult(sim, events.finished === "clear"));
      else if (sim.mode !== "done" && sim.mode !== "failed") ctx.challenge.progress(swingProgress(sim));
      followCamera(sim, input.dt);
      swingLineAt(sim.s, line);
      const off = sim.mode === "launch" ? 1 - Math.min(1, sim.held / 1.15) : 0;
      const vine = sim.mode === "vine" ? sim.vines[sim.node]! : null;
      const facing = sim.mode === "bounce" ? -1 : 1;
      return {
        x: REGION.x + line.x + START_OFF.x * off,
        y: sim.y,
        z: REGION.z + line.z + START_OFF.z * off,
        yaw: Math.atan2(line.dx * facing, line.dz * facing),
        speed: Math.abs(sim.vs),
        airborne: sim.mode !== "deck" && sim.mode !== "raft" && sim.mode !== "finale" && sim.mode !== "done",
        pitch: vine ? -vine.theta * 0.8 : sim.mode === "air" ? Math.max(-0.4, Math.min(0.4, -sim.vy * 0.05)) : 0,
        playerPose: vine || sim.mode === "air" || sim.mode === "bounce" ? "sit" : "idle",
      };
    },
    onDismount() {
      if (visual.sim === sim) {
        visual.sim = null;
        engine?.setCameraOverride(null);
      }
      return { x: REGION.x + SWING_START.x, z: REGION.z + SWING_START.z, yaw: -Math.PI / 2 };
    },
  };
  if (!ctx.startRide(ride)) return false;
  visual.sim = sim;
  playMushroomBoing();
  return true;
}

export const forestSwingActivity: WorldActivityDefinition = {
  id: FOREST_SWING_ACTIVITY_ID,
  spots: [{
    id: "forest-swing:start",
    regionId: "forest",
    lx: SWING_START.x,
    lz: SWING_START.z,
    radius: 3.2,
    prompt: SWING_PROMPT,
    icon: "leaf",
    tone: "moss",
    priority: "facility",
  }],
  createStage(ctx) {
    engine = ctx;
    const stage = createForestSwingStage(ctx, visual);
    return {
      ...stage,
      dispose() {
        visual.sim = null;
        engine = null;
        stage.dispose?.();
      },
    };
  },
  challenge: {
    name: SWING_NAME,
    icon: "leaf",
    controls: SWING_CONTROLS,
    tiers: swingTiers,
    start: launch,
    stop() {
      if (engine?.getActiveRideId() === FOREST_SWING_RIDE_ID) engine.stopRide();
    },
  },
  onInteract: (_spot, ctx) => ctx.challenge.open(),
};
