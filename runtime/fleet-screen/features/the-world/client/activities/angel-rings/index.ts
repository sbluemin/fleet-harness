import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import { getWorldStoreSnapshot } from "../../world-store.js";
import { playSkyRingPass } from "../../engine/world-audio.js";
import {
  pickActivityText, type ActivityLocalizedText, type WorldActivityActionContext, type WorldActivityDefinition,
  type WorldChallengeProgress, type WorldChallengeResult, type WorldRideHandle,
} from "../activity-contract.js";
import { ANGEL_RINGS_ID, MELODY, PERFECT_SECONDS, RingFlight } from "./course.js";
import { DEVIL_PERFECT_SECONDS, DEVIL_RINGS_ID, DEVIL_UNLOCK, hasAngelSet, touchesChain } from "./devil.js";
import { createRingStage } from "./stage.js";

const RING_NAME = { ko: "천사의 고리", en: "Angel Rings" };
const DEVIL_NAME = { ko: "악마의 고리", en: "Devil Rings" };
export function ringEntryName(records: Readonly<Record<string, number>>) {
  return (records[DEVIL_UNLOCK] ?? 0) > 0
    ? { ko: "천사와 악마의 고리", en: "Angel & Devil Rings" } : RING_NAME;
}

const controls = {
  ko: "자동 전진 · WASD 또는 방향키로 상하좌우 이동 · Space 감속 · Shift 가속",
  en: "Fly forward automatically · WASD or arrows to steer up, down, left and right · Space to slow · Shift to boost",
};
const count = { ko: "고리", en: "Rings" };
const failures = {
  chain: { ko: "불사슬에 닿았어요", en: "Hit the fire chain" },
  decoy: { ko: "사슬로 막힌 가짜 문이에요", en: "Flew into a false gate" },
  storm: { ko: "먹구름과 충돌", en: "Hit a storm cloud" },
  timeout: { ko: "시간 초과", en: "Out of time" },
  wrongNote: { ko: "다른 음을 연주했어요", en: "Wrong note" },
};

function guide(s: RingFlight): ActivityLocalizedText {
  if (s.revealing) return s.after < 1.15 && !s.reduced
    ? { ko: "천상의 문이 흔들려요", en: "Heaven’s Gate trembles" }
    : { ko: "악마의 문이 열려요", en: "The Devil’s Gate opens" };
  if (s.outcome) return s.outcome === "clear" ? (s.devil ? DEVIL_NAME : RING_NAME) : failures[s.outcome];
  if (s.rewind > 0) return { ko: "빗나갔어요! 다시 조준하세요", en: "Missed! Line up again" };
  const gate = s.gate(s.passed);
  const dx = gate.x - s.x;
  // 불사슬이 가운데를 지날 때는 더 넓은 틈을 가리킨다.
  const gap = gate.chainY === null ? 0 : (gate.y >= gate.chainY ? 1 : -1) * gate.radius * 0.48;
  const dy = gate.y + gap - s.y;
  const aligned = Math.hypot(dx, gate.y - s.y) < gate.radius * 0.65 && !touchesChain(gate, s.y);
  const arrow = aligned ? "◎"
    : ["→", "↗", "↑", "↖", "←", "↙", "↓", "↘"][(Math.round(Math.atan2(dy, dx) * 4 / Math.PI) + 8) % 8];
  if (s.devil) {
    if (s.tier === 1) return { ko: `사슬 없는 문으로  ${arrow}`, en: `Find the unchained gate  ${arrow}` };
    if (gate.portal) return { ko: `악마의 문  ${arrow}`, en: `Devil’s Gate  ${arrow}` };
    return { ko: `불사슬을 피해요  ${arrow}`, en: `Dodge the fire chain  ${arrow}` };
  }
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
    revealed: s.revealing,
    perfect: s.outcome === "clear" && s.perfect,
    stats: [
      ...(reason ? [{ label: { ko: "실패 이유", en: "Reason" }, value: pickActivityText(reason, ctx.locale) }] : []),
      { label: count, value: `${s.passed}/${s.course.centers.length}` },
      { label: { ko: "비행 시간", en: "Flight time" }, value: `${s.seconds.toFixed(1)}s` },
    ],
  };
}

let stage: ReturnType<typeof createRingStage> | null = null;

function start(tier: WorldChallengeTier, ctx: WorldActivityActionContext, devil = false): boolean {
  const view = stage;
  if (!view) return false;
  const unlocked = ctx.storage.getRecord(DEVIL_UNLOCK) > 0;
  if (devil && !unlocked) return false;
  // 이번 성공으로 마지막 소품을 받더라도 다음 비행부터 문이 바뀐다.
  const canReveal = !devil && tier === 3 && !unlocked && hasAngelSet(getWorldStoreSnapshot().wardrobe.owned);
  const s = new RingFlight(tier, view.reduced(), devil, canReveal, ctx.challenge.headwind);
  // 재도전할 때는 이전 비행에서 내리며 저장해 둔 귀환 지점을 이어받는다.
  const retry = ctx.activeRideId === ANGEL_RINGS_ID || ctx.activeRideId === DEVIL_RINGS_ID;
  const landing = retry ? null : view.landing(ctx.playerX, ctx.playerZ);
  let reported = false;
  const ride: WorldRideHandle = {
    id: devil ? DEVIL_RINGS_ID : ANGEL_RINGS_ID,
    bannerLabel: controls,
    step(input) {
      const event = s.step(input);
      const passed = event === "pass" || event === "clear";
      if (event === "clear" && s.revealing) {
        void ctx.storage.mutate({ recordOps: [{ id: DEVIL_UNLOCK, mode: "max", value: 1 }] }).then(saved => {
          if (!saved.applied) ctx.pushToast({ ko: "악마의 문을 저장하지 못했어요.", en: "Couldn’t save the Devil’s Gate." });
        });
      }
      if (event === "preview") playSkyRingPass(MELODY[s.preview]!);
      else if (passed && devil) ctx.playSfx("drum");
      else if (passed) playSkyRingPass(tier === 2 ? MELODY[s.passed - 1]! : s.passed);
      else if (event) ctx.playSfx(event === "storm" || event === "chain" ? "drum" : "pop");
      const burst = passed ? (devil ? 0xff9258 : 0xffc554)
        : event === "storm" ? 0xbc95ff : event === "chain" || event === "decoy" ? 0xff3854 : null;
      const position = view.show(s, burst);
      if (!reported) ctx.challenge.progress(progress(s));
      if (s.outcome && !reported && s.after >= (s.revealing ? (s.reduced ? 1.6 : 3.4) : 0.75)) {
        reported = true;
        if (s.outcome === "clear") ctx.playSfx("cheer");
        ctx.challenge.finish(result(s, ctx));
      }
      return {
        ...position, yaw: Math.PI, speed: Math.max(0, s.speed), playerPose: "fly", airborne: true,
        pitch: 0.42, roll: s.reduced || s.outcome ? 0 : -s.turn * 0.34,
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
    alternate: { id: DEVIL_RINGS_ID, record: DEVIL_UNLOCK },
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

// 두 도전이 비행 자리와 무대를 함께 쓰고 기록과 보상은 각자 쓴다.
export const devilRingsActivity: WorldActivityDefinition = {
  id: DEVIL_RINGS_ID,
  notebook: { name: DEVIL_NAME, icon: "fire", requires: DEVIL_UNLOCK },
  onInteract(_spot, ctx) {
    if (ctx.storage.getRecord(DEVIL_UNLOCK) > 0) ctx.challenge.open();
  },
  challenge: {
    alternate: { id: ANGEL_RINGS_ID, record: DEVIL_UNLOCK },
    name: DEVIL_NAME, icon: "fire", controls,
    tiers: [
      {
        goal: { ko: "28초 안에 사슬로 막힌 가짜 문을 피해 불고리 5개를 통과하세요.",
          en: "Fly through 5 rings in 28 seconds. Avoid the gates crossed with chains." },
        perfect: { ko: "한 번도 빗나가지 않기", en: "Never miss a ring" },
        atmosphere: { time: "sunset", weather: "clear" },
      },
      {
        goal: { ko: "23초 안에 오르내리는 불사슬을 피해 흔들리는 고리 6개를 통과하세요.",
          en: "Dodge the rising and falling chains. Fly through 6 swaying rings in 23 seconds." },
        perfect: { ko: `빗나가지 않고 ${DEVIL_PERFECT_SECONDS}초 안에 통과`, en: `No misses in ${DEVIL_PERFECT_SECONDS} seconds or less` },
        atmosphere: { time: "night", weather: "clear" },
      },
      {
        goal: { ko: "20초 안에 불사슬을 피해 좁아지는 고리 6개와 악마의 문을 통과하세요.",
          en: "Dodge the chains through 6 shrinking rings and the Devil’s Gate in 20 seconds." },
        atmosphere: { time: "night", weather: "clear" },
      },
    ],
    start: (tier, ctx) => start(tier, ctx, true),
    stop: () => stage?.end(),
  },
};
