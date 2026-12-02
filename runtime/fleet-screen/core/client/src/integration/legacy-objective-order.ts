/**
 * 서버 order가 생기기 전 브라우저에 남아 있던 Objective 순서.
 * 키는 예전 캔버스 저장(`fleet-console.canvas.<theaterId>`)의 `objectiveRecordOrder` 필드다.
 */

import { getTransitionalStorage } from "../runtime/transitional/index.js";

const STORAGE_KEY_PREFIX = "fleet-console.canvas.";

export function readLegacyObjectiveOrder(theaterId: string): readonly string[] {
  try {
    const raw = getTransitionalStorage().device.get(storageKey(theaterId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? normalizeObjectiveOrder(parsed.objectiveRecordOrder) : [];
  } catch {
    return [];
  }
}

export function clearLegacyObjectiveOrder(theaterId: string): void {
  try {
    const device = getTransitionalStorage().device;
    const raw = device.get(storageKey(theaterId));
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !("objectiveRecordOrder" in parsed)) return;
    delete parsed.objectiveRecordOrder;
    device.set(storageKey(theaterId), JSON.stringify(parsed));
  } catch {
    // 저장소를 쓸 수 없으면 다음 수화에서 다시 시도한다.
  }
}

function storageKey(theaterId: string): string {
  return `${STORAGE_KEY_PREFIX}${theaterId}`;
}

function normalizeObjectiveOrder(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const objectiveRecordOrder: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || seen.has(id)) continue;
    seen.add(id);
    objectiveRecordOrder.push(id);
  }
  return objectiveRecordOrder;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
