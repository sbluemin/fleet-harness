import type {
  ActivityLocalizedText,
  WorldChallengeProgress,
  WorldChallengeResult,
  WorldChallengeTierSpec,
} from "../activity-contract.js";
import { SWING_STAGES, type SwingStage } from "./course.js";
import type { SwingSim } from "./sim.js";

const t = (ko: string, en: string): ActivityLocalizedText => ({ ko, en });

export const SWING_NAME = t("덩굴 그네", "Vine Swing");
export const SWING_PROMPT = t("덩굴 그네 타기", "Ride the vine swings");

export interface SwingStageCopy {
  readonly goal: ActivityLocalizedText;
  readonly twist: ActivityLocalizedText;
}

export const SWING_STAGE_COPY: Readonly<Record<SwingStage, SwingStageCopy>> = {
  1: {
    goal: t("구리 종 울리기", "Ring the copper bell"),
    twist: t("덩굴 여섯 줄을 건너요. 놓으면 어디로 날아갈지 점선이 알려 줘요.", "Cross six vines. A dotted arc shows where you’ll fly."),
  },
  2: {
    goal: t("은 종 울리기", "Ring the silver bell"),
    twist: t("마른 덩굴은 금세 끊어지고, 잎 바구니는 쉬지 않고 움직여요.", "Dry vines snap quickly and the leaf basket never stays still."),
  },
  3: {
    goal: t("꼭대기 황금 종 울리기", "Ring the golden bell at the top"),
    twist: t("달꽃 덩굴은 빛나는 동안만 잡혀요. 점선 없이 숲 꼭대기까지 올라가요.", "Moonflower vines hold only while they glow. Climb to the treetop with no dotted arc."),
  },
};

export const SWING_CONTROLS = t("W·S로 덩굴을 밀고 Space로 놓거나 뛰어요.", "Push the vine with W·S. Press Space to let go or jump.");

export const swingKeys = (sim: SwingSim): ActivityLocalizedText => sim.mode === "finale" || sim.mode === "done"
  ? t("종소리가 숲에 퍼져요", "The bell rings through the forest")
  : sim.mode === "vine"
  ? t("W·S 밀기 · Space 놓기", "W·S swing · Space let go")
  : t("W·S 걷기 · Space 뛰기", "W·S walk · Space jump");

const tierSpec = (stage: SwingStage): WorldChallengeTierSpec => {
  const { goal, twist } = SWING_STAGE_COPY[stage];
  const { parSec } = SWING_STAGES[stage];
  return {
    goal: t(`${goal.ko}. ${twist.ko}`, `${goal.en}. ${twist.en}`),
    ...(stage < 3 ? { perfect: t(`한 번도 떨어지지 않고 ${parSec}초 안에`, `No falls, within ${parSec} seconds`) } : {}),
    ...(stage === 3 ? { atmosphere: { time: "night" } } : {}),
  };
};
export const swingTiers = [tierSpec(1), tierSpec(2), tierSpec(3)] as const;

const isPerfect = (sim: SwingSim): boolean => sim.stage < 3 && sim.falls === 0 && sim.time <= SWING_STAGES[sim.stage].parSec;

export function swingProgress(sim: SwingSim): WorldChallengeProgress {
  const spec = SWING_STAGES[sim.stage];
  return {
    goal: SWING_STAGE_COPY[sim.stage].goal,
    elapsed: sim.time,
    lives: { left: Math.max(0, spec.leaves - sim.falls), max: spec.leaves },
    count: { value: sim.progress, max: spec.nodes.length - 1, label: t("덩굴 길", "Vines") },
    ...(sim.stage < 3 ? { perfect: isPerfect(sim) } : {}),
  };
}

export function swingResult(sim: SwingSim, success: boolean): WorldChallengeResult {
  return {
    success,
    perfect: success && isPerfect(sim),
    stats: [
      { label: t("시간", "Time"), value: `${sim.time.toFixed(1)}s` },
      { label: t("떨어진 횟수", "Falls"), value: String(sim.falls) },
      { label: t("쉬지 않고 이은 덩굴", "Longest chain"), value: String(sim.bestChain) },
    ],
  };
}

export const SWING_TOAST = {
  fell: t("폭신! 버섯이 마지막 발판으로 튕겨 줬어요.", "Boing! The mushroom bounced you back to the last deck."),
} as const;
