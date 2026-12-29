import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import { playSkyRingPass } from "../../engine/world-audio.js";
import {
  pickActivityText, type ActivityLocalizedText, type WorldActivityActionContext, type WorldActivityDefinition,
  type WorldChallengeProgress, type WorldChallengeResult, type WorldRideHandle,
} from "../activity-contract.js";
import { ANGEL_RINGS_ID, MELODY, PERFECT_SECONDS, RingFlight } from "./course.js";
import { createRingStage } from "./stage.js";

export const RING_NAME = { ko: "천사의 고리", en: "Angel Rings" };
const controls = {
  ko: "자동 전진 · WASD 또는 방향키로 상하좌우 이동 · Space 감속 · Shift 가속",
  en: "Fly forward automatically · WASD or arrows to steer up, down, left and right · Space to slow · Shift to boost",
};
const count = { ko: "고리", en: "Rings" };
const failures = {
  storm: { ko: "먹구름과 충돌", en: "Hit a storm cloud" },
  timeout: { ko: "시간 초과", en: "Out of time" },
  wrongNote: { ko: "다른 음을 연주했어요", en: "Wrong note" },
};

function guide(s: RingFlight): ActivityLocalizedText {
  if (s.outcome) return s.outcome === "clear" ? RING_NAME : failures[s.outcome];
  if (s.rewind > 0) return { ko: "빗나갔어요! 다시 조준하세요", en: "Missed! Line up again" };
  const gate = s.gate(s.passed);
  const dx = gate.x - s.x;
  const dy = gate.y - s.y;
  const arrow = Math.hypot(dx, dy) < gate.radius * 0.65 ? "◎"
    : ["→", "↗", "↑", "↖", "←", "↙", "↓", "↘"][(Math.round(Math.atan2(dy, dx) * 4 / Math.PI) + 8) % 8];
  if (s.tier === 2) {
    const listen = s.intro > 0;
    const sequence = MELODY.map((n, i) => i === (listen ? s.preview : s.passed) ? `[${n}]` : n).join("  ");
    const score = `♪  ${sequence}`;
    return listen ? { ko: `들어 보세요  ${score}`, en: `Listen  ${score}` }
      : { ko: `${score}  ${arrow}`, en: `${score}  ${arrow}` };
  }
  if (gate.portal) return { ko: `천상의 문  ${arrow}`, en: `Heaven’s Gate  ${arrow}` };
  if (s.tier === 3) return { ko: `먹구름을 피해요  ${arrow}`, en: `Dodge the clouds  ${arrow}` };
  return { ko: `빛나는 고리로  ${arrow}`, en: `Aim for the glow  ${arrow}` };
}

function progress(s: RingFlight): WorldChallengeProgress {
  return {
    goal: guide(s),
    count: { label: count, value: s.passed, max: s.course.centers.length },
    distance: s.outcome ? 0 : Math.max(0, (s.passed + 1) * s.course.spacing - s.distance),
    timeLeft: s.course.seconds - s.seconds,
    perfect: s.tier === 3 ? undefined : s.perfect && s.outcome === "clear" ? "done" : s.perfect,
  };
}

function result(s: RingFlight, ctx: WorldActivityActionContext): WorldChallengeResult {
  const reason = s.outcome && s.outcome !== "clear" ? failures[s.outcome] : null;
  return {
    success: s.outcome === "clear",
    perfect: s.outcome === "clear" && s.perfect,
    stats: [
      ...(reason ? [{ label: { ko: "실패 이유", en: "Reason" }, value: pickActivityText(reason, ctx.locale) }] : []),
      { label: count, value: `${s.passed}/${s.course.centers.length}` },
      { label: { ko: "비행 시간", en: "Flight time" }, value: `${s.seconds.toFixed(1)}s` },
    ],
  };
}

let stage: ReturnType<typeof createRingStage> | null = null;

function start(tier: WorldChallengeTier, ctx: WorldActivityActionContext): boolean {
  const view = stage;
  if (!view) return false;
  const s = new RingFlight(tier, view.reduced());
  // 재도전할 때는 이전 비행에서 내리며 저장해 둔 귀환 지점을 이어받는다.
  const landing = ctx.activeRideId === ANGEL_RINGS_ID ? null : view.landing(ctx.playerX, ctx.playerZ);
  let reported = false;
  const ride: WorldRideHandle = {
    id: ANGEL_RINGS_ID,
    bannerLabel: controls,
    step(input) {
      const event = s.step(input);
      const passed = event === "pass" || event === "clear";
      if (event === "preview") playSkyRingPass(MELODY[s.preview]!);
      else if (passed) playSkyRingPass(tier === 2 ? MELODY[s.passed - 1]! : s.passed);
      else if (event) ctx.playSfx(event === "storm" ? "drum" : "pop");
      const position = view.show(s, passed ? 0xffc554 : event === "storm" ? 0xbc95ff : null);
      if (!reported) ctx.challenge.progress(progress(s));
      if (s.outcome && !reported && s.after >= 0.75) {
        reported = true;
        if (s.outcome === "clear") ctx.playSfx("cheer");
        ctx.challenge.finish(result(s, ctx));
      }
      return {
        ...position, yaw: Math.PI, speed: s.speed, playerPose: "fly", airborne: true,
        pitch: 0.42, roll: s.reduced || s.outcome || s.intro > 0 ? 0 : -input.turn * 0.34,
      };
    },
    onDismount() {
      view.end();
      return landing;
    },
  };
  return ctx.startRide(ride);
}

export const angelRingsActivity: WorldActivityDefinition = {
  id: ANGEL_RINGS_ID,
  challenge: {
    name: RING_NAME, icon: "sparkle", controls,
    tiers: [
      {
        goal: { ko: "45초 안에 빛나는 고리 4개를 차례로 통과하세요.", en: "Fly through 4 glowing rings in order in 45 seconds." },
        perfect: { ko: "한 번도 빗나가지 않기", en: "Never miss a ring" },
        atmosphere: { time: "day", weather: "clear" },
      },
      {
        goal: { ko: "32초 안에 움직이는 고리로 들려준 다섯 음을 연주하세요. 숫자가 음의 순서예요.",
          en: "Play back 5 notes through moving rings in 32 seconds. Follow the numbers." },
        perfect: { ko: `빗나가지 않고 ${PERFECT_SECONDS}초 안에 통과`, en: `No misses in ${PERFECT_SECONDS} seconds or less` },
        atmosphere: { time: "night", weather: "clear" },
      },
      {
        goal: { ko: "25초 안에 먹구름을 피해 크기가 바뀌는 고리 5개와 천상의 문을 통과하세요.",
          en: "Dodge storm clouds and fly through 5 pulsing rings and Heaven’s Gate in 25 seconds." },
        atmosphere: { time: "sunset", weather: "clear" },
      },
    ],
    start,
    stop: () => stage?.end(),
  },
  createStage(ctx) {
    const own = createRingStage(ctx);
    stage = own;
    return {
      root: own.root,
      dispose() {
        if (stage === own) stage = null;
        own.dispose();
      },
    };
  },
  onInteract(_spot, ctx) {
    ctx.challenge.open();
  },
};
