import type { EffortExposure, ModelReasoningEffort } from "../models.js";

export function exposedEffortLadder(
  modelId: string,
  ladder: readonly ModelReasoningEffort[],
  exposure: EffortExposure | undefined,
): readonly ModelReasoningEffort[] {
  const chosen = exposure?.[modelId];
  if (chosen === undefined || chosen.length === 0) return ladder;
  const narrowed = ladder.filter((rung) => chosen.includes(rung));
  return narrowed.length > 0 ? narrowed : ladder;
}
