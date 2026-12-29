import type { WorldChallengeTier } from "../../../shared/world-challenge.js";
import { NAVAL_BASE_LAYOUT } from "../../engine/regions/naval-base/layout.js";
import {
  pickActivityText, type WorldActivityActionContext, type WorldActivityDefinition,
  type WorldChallengeProgress, type WorldRideHandle,
} from "../activity-contract.js";
import { DUEL_SHELLS, SaluteRound } from "./range.js";
import { createSaluteStage, SALUTE_FOV } from "./stage.js";

const { pier } = NAVAL_BASE_LAYOUT;
const post = { x: pier.cannon.x - 0.6, z: pier.z, yaw: Math.PI + pier.cannon.yaw };
const pose = { ...post, y: pier.y, playerPose: "idle", speed: 0, camera: { fov: SALUTE_FOV } } as const;
const controls = {
  ko: "← → 방향 · ↑ ↓ 사거리 · Space 발사",
  en: "← → Aim · ↑ ↓ Range · Space Fire",
};
const perfect = { ko: "한 발도 놓치지 않기", en: "Never miss a shot" };
const hits = { ko: "명중", en: "Hits" };
const failures = {
  empty: { ko: "포탄을 다 썼어요", en: "Out of shells" },
  sunk: { ko: "반격에 세 번 맞았어요", en: "Hit three times" },
};

function progress(s: SaluteRound): WorldChallengeProgress {
  const count = { value: s.hits, max: s.goal, label: hits };
  if (s.outcome) {
    const goal = s.outcome === "clear"
      ? (s.tier === 3 ? { ko: "유령선을 물리쳤어요!", en: "Ghost ship defeated!" } : { ko: "모두 명중!", en: "All targets down!" })
      : failures[s.outcome];
    return { goal, count, elapsed: s.time, perfect: s.perfect ? "done" : undefined };
  }
  if (s.tier < 3) {
    const left = s.limit - s.fired;
    const hint = s.tier === 1
      ? { ko: "점선을 따라 부표를 맞혀요", en: "Line up the dots with a buoy" }
      : { ko: "움직이는 쪽을 앞질러 쏴요", en: "Aim ahead of the buoys" };
    return {
      goal: { ko: `${hint.ko} · 포탄 ${left}발`, en: `${hint.en} · Shells ${left}` },
      count, elapsed: s.time, perfect: s.perfect,
    };
  }
  const seconds = Math.ceil(s.counter);
  const left = s.limit - s.fired;
  const danger = s.incoming ? { ko: "유령선이 쐈어요!", en: "Incoming!" }
    : { ko: `반격까지 ${seconds}초`, en: `Counter in ${seconds}s` };
  const status = s.reload > 0 ? { ko: "장전 중", en: "Reloading" } : { ko: "명중하면 저지", en: "Hit to interrupt" };
  return {
    goal: {
      ko: `${danger.ko} · ${status.ko} · 포탄 ${left}발`,
      en: `${danger.en} · ${status.en} · Shells ${left}`,
    },
    count, lives: { left: s.hearts, max: 3 }, elapsed: s.time,
  };
}

let stage: ReturnType<typeof createSaluteStage> | null = null;

function start(tier: WorldChallengeTier, ctx: WorldActivityActionContext) {
  const view = stage;
  if (!view?.ready()) {
    ctx.pushToast({ ko: "대포를 준비하고 있어요. 잠시 후 다시 시도해 주세요.", en: "The cannon is loading. Try again shortly." });
    return false;
  }
  const s = new SaluteRound(tier);
  let reported = false;
  const ride: WorldRideHandle = {
    id: "naval-salute:gun", bannerLabel: controls,
    step(input) {
      if (!reported) {
        s.step(input, view.impact);
        view.draw(s, input.dt);
        ctx.challenge.progress(progress(s));
        if (s.outcome && s.sinceEnd > (s.outcome === "clear" ? 2.55 : 0.85)) {
          reported = true;
          const success = s.outcome === "clear";
          const reason = s.outcome === "clear" ? null : failures[s.outcome];
          ctx.challenge.finish({
            success, perfect: success && s.perfect,
            stats: [
              ...(reason ? [{ label: { ko: "실패 이유", en: "Reason" }, value: pickActivityText(reason, ctx.locale) }] : []),
              { label: hits, value: `${s.hits}/${s.goal}` },
              { label: { ko: "발사", en: "Shots" }, value: String(s.fired) },
              ...(success && tier === 3 ? [{ label: { ko: "시간", en: "Time" }, value: `${s.time.toFixed(1)}s` }] : []),
            ],
          });
        }
      }
      return pose;
    },
    onDismount() {
      view.end();
      return post;
    },
  };
  if (!ctx.startRide(ride)) return false;
  view.begin();
  return true;
}

export const navalSaluteActivity: WorldActivityDefinition = {
  id: "naval-salute",
  spots: [{
    id: "naval-salute:cannon", x: pier.cannon.x, z: pier.cannon.z, radius: 3.7,
    prompt: { ko: "예포 쏘기", en: "Fire a salute" }, icon: "confetti", tone: "amber",
  }],
  challenge: {
    name: { ko: "예포 사격", en: "Cannon Salute" }, icon: "confetti", controls,
    tiers: [
      { goal: { ko: "5발 안에 고정 부표 3개 맞히기", en: "Hit 3 fixed buoys in 5 shots" }, perfect,
        atmosphere: { time: "day", weather: "clear" } },
      { goal: { ko: "8발 안에 움직이는 부표 5개 맞히기", en: "Hit 5 moving buoys in 8 shots" }, perfect,
        atmosphere: { time: "sunset", weather: "clear" } },
      { goal: {
        ko: `포탄 ${DUEL_SHELLS}발로 유령선 5번 맞히기 · 반격 3번에 패배`,
        en: `Land 5 of ${DUEL_SHELLS} shots on the ghost ship before it hits you 3 times`,
      },
        atmosphere: { time: "night", weather: "clear" } },
    ],
    start, stop: () => stage?.end(),
  },
  createStage(ctx) {
    const own = createSaluteStage(ctx);
    stage = own;
    return { ...own, dispose() {
      if (stage === own) stage = null;
      own.dispose();
    } };
  },
  onInteract(_spot, ctx) {
    ctx.challenge.open();
  },
};
