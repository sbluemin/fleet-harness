import { registerConnectionSwitchReset } from "../../../../core/client/src/runtime/store-classification.js";

/** 서버 `server.ts`의 채널 이름과 같은 값 — 사용자 화면에 보내는 사건. */
export const OBJECTIVE_REVEAL_EVENT_CHANNEL = "objective:reveal";

export interface ObjectiveReveal {
  readonly objectiveId: string;
  readonly reason: string;
  readonly at: number;
}

const reveals = new Map<string, ObjectiveReveal>();
const revealListeners = new Set<() => void>();

registerConnectionSwitchReset("execution:objective-reveals", () => {
  if (reveals.size === 0) return;
  reveals.clear();
  for (const listener of revealListeners) listener();
});

export function isObjectiveRevealEvent(value: unknown): value is ObjectiveReveal {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.objectiveId === "string" && typeof record.reason === "string" && typeof record.at === "number";
}

export function recordObjectiveReveal(event: ObjectiveReveal): void {
  reveals.set(event.objectiveId, { objectiveId: event.objectiveId, reason: event.reason.slice(0, 200), at: event.at });
  for (const listener of revealListeners) listener();
}

export function clearObjectiveReveal(objectiveId: string): void {
  if (!reveals.delete(objectiveId)) return;
  for (const listener of revealListeners) listener();
}

export function getObjectiveReveal(objectiveId: string): ObjectiveReveal | null {
  return reveals.get(objectiveId) ?? null;
}

export function subscribeObjectiveReveals(listener: () => void): () => void {
  revealListeners.add(listener);
  return () => { revealListeners.delete(listener); };
}
