import { createServerBucket } from "../../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

/** 서버 `server.ts`의 채널 이름과 같은 값 — 사용자 화면에 보내는 사건. */
export const OBJECTIVE_REVEAL_EVENT_CHANNEL = "objective:reveal";

export interface ObjectiveReveal {
  readonly objectiveId: string;
  readonly reason: string;
  readonly at: number;
}

export const OBJECTIVE_REVEALS_RETAIN_KEY = "execution:objective-reveals";

const reveals = createServerBucket<Map<string, ObjectiveReveal>>({
  key: OBJECTIVE_REVEALS_RETAIN_KEY,
  create: () => new Map(),
  dispose: (map) => { map.clear(); },
});
const revealListeners = new Set<() => void>();

export function isObjectiveRevealEvent(value: unknown): value is ObjectiveReveal {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record.objectiveId === "string" && typeof record.reason === "string" && typeof record.at === "number";
}

export function recordObjectiveReveal(event: ObjectiveReveal, server: ServerStore | null): void {
  reveals.of(server).set(event.objectiveId, { objectiveId: event.objectiveId, reason: event.reason.slice(0, 200), at: event.at });
  for (const listener of revealListeners) listener();
}

export function clearObjectiveReveal(objectiveId: string, server: ServerStore | null): void {
  if (!reveals.of(server).delete(objectiveId)) return;
  for (const listener of revealListeners) listener();
}

export function getObjectiveReveal(objectiveId: string, server: ServerStore | null): ObjectiveReveal | null {
  return reveals.of(server).get(objectiveId) ?? null;
}

export function subscribeObjectiveReveals(listener: () => void): () => void {
  revealListeners.add(listener);
  return () => { revealListeners.delete(listener); };
}
