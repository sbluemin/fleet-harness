/** 추론 강도의 순서와 가까운 단 고르기 — 난이도를 모델이 노출한 사다리로 옮길 때 쓴다. */
import type { ModelReasoningEffort } from "../models.js";

/** 카탈로그 사다리의 순서. 가까움은 이 축 위의 거리로 잰다. */
export const EFFORT_ORDER: readonly ModelReasoningEffort[] = ["low", "medium", "high", "xhigh", "max", "persistent"];

export function nearestRung(
  ladder: readonly ModelReasoningEffort[],
  target: ModelReasoningEffort,
): ModelReasoningEffort | undefined {
  if (ladder.length === 0) return undefined;
  const wanted = EFFORT_ORDER.indexOf(target);
  return [...ladder].sort((a, b) => {
    const da = Math.abs(EFFORT_ORDER.indexOf(a) - wanted);
    const db = Math.abs(EFFORT_ORDER.indexOf(b) - wanted);
    return da - db || EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b);
  })[0];
}
