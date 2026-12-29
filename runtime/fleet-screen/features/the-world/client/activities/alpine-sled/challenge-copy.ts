import type { ActivityLocalizedText } from "../activity-contract.js";
import type { ChallengeFailReason, ChallengeState } from "./challenge-sim.js";

export const CHALLENGE_SPOT_PROMPT: ActivityLocalizedText = { ko: "눈썰매 도전하기", en: "Take the Sled Challenge" };

export const CHALLENGE_COPY = {
  name: { ko: "설산 눈썰매 도전", en: "Alpine Sled Challenge" },
  controls: {
    ko: "A · D 방향, Space 점프, W 웅크려 빠르게, S 속도 줄이기",
    en: "A · D to steer, Space to hop, W to tuck and speed up, S to slow down",
  },
  goal1: { ko: "28초 안에 결승 문까지. 깃발 문을 세 번 놓치면 실패", en: "Reach the finish in 28s. Miss three gates and you’re out" },
  perfect1: { ko: "깃발 문 21개를 모두 통과", en: "Clear all 21 gates" },
  goal2: { ko: "24초 안에 결승 문까지. 눈덩이와 바위를 피하고 갈라진 틈은 뛰어넘기", en: "24s to the finish. Dodge snowballs and rocks, and hop the crevasses" },
  perfect2: { ko: "한 번도 부딪히지 않고 별 수정 10개 모으기", en: "No hits, all 10 star crystals" },
  goal3: { ko: "눈보라 치는 밤, 뒤쫓는 눈사태를 따돌리기. 그림자 진 곳에는 눈처마가 떨어져요", en: "Outrun the avalanche through a night blizzard. Cornices fall where a shadow appears" },
  close: { ko: "눈사태가 바로 뒤예요! 부딪히지 말고 W로 달아나세요", en: "The avalanche is right behind you! Stay clean and tuck with W" },
  go: { ko: "출발!", en: "Go!" },
  gates: { ko: "깃발", en: "Gates" },
  stars: { ko: "별", en: "Stars" },
  time: { ko: "시간", en: "Time" },
  reason: { ko: "실패 이유", en: "Reason" },
  riding: { ko: "Space 점프 · 내리기", en: "Space to hop · Step off" },
} as const satisfies Record<string, ActivityLocalizedText>;

export const CHALLENGE_FAIL_COPY: Readonly<Record<ChallengeFailReason, ActivityLocalizedText>> = {
  missedGates: { ko: "깃발 문을 세 번 놓쳤어요", en: "Missed three gates" },
  collision: { ko: "장애물에 세 번 부딪혔어요", en: "Hit obstacles three times" },
  time: { ko: "시간이 다 됐어요", en: "Out of time" },
  avalanche: { ko: "눈사태에 따라잡혔어요", en: "Caught by the avalanche" },
};

/** 수치는 공용 진행 표시가 보여 주므로 여기서는 지금 누를 것만 알린다. */
export function challengeBanner(state: ChallengeState, reason: ChallengeFailReason | null, count: number): ActivityLocalizedText {
  if (state.phase === "countdown") return { ko: `${count}`, en: `${count}` };
  if (state.phase === "failed" && reason) {
    const why = CHALLENGE_FAIL_COPY[reason];
    return { ko: `${why.ko} · Space 바로 다시`, en: `${why.en} · Space to retry` };
  }
  return CHALLENGE_COPY.riding;
}
