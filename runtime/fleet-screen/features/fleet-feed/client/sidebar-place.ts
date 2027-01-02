import { useSyncExternalStore } from "react";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";

/**
 * 왼쪽 목록에서 전체 채팅 줄이 서는 자리. 처음에는 맨 위이고, 끌어 옮기면 옮긴 자리를 이 기기가 기억한다.
 *
 * 사령관과 태스크포스의 순서는 서버의 배치에 남지만 이 줄은 거기에 없다. 배치의 줄은 살아 있는 사령관과 방의 id로만 확인되고,
 * 옛 화면은 모르는 id를 지운다. 그래서 이 줄은 곁의 줄을 기준으로 자리를 적고 그릴 때 끼워 넣는다.
 */
export const FLEET_FEED_ROW = "fleet-feed";
const KEY = "fleet.feed.sidebarPlace.v1";

/** `targetId`가 없으면 그 섹션의 끝이다. */
export interface FleetFeedRowPlace { readonly sectionId: string | null; readonly targetId: string | null; readonly after: boolean }

const listeners = createListenerSet();
let held: { readonly place: FleetFeedRowPlace | null } | null = null;

function load(): FleetFeedRowPlace | null {
  try {
    const saved = JSON.parse(getOptionalScreenStorage()?.device.get(KEY) ?? "null") as Partial<FleetFeedRowPlace> | null;
    if (!saved || typeof saved !== "object") return null;
    return { sectionId: typeof saved.sectionId === "string" ? saved.sectionId : null, targetId: typeof saved.targetId === "string" ? saved.targetId : null, after: saved.after === true };
  } catch {
    return null;
  }
}
const read = (): FleetFeedRowPlace | null => (held ??= { place: load() }).place;

/** `null`이면 맨 위다. */
export function saveFleetFeedRowPlace(place: FleetFeedRowPlace | null): void {
  held = { place };
  try { getOptionalScreenStorage()?.device.set(KEY, place ? JSON.stringify(place) : null); } catch { /* 이 화면에서는 옮긴 자리에 선다. */ }
  listeners.emit();
}
export const useFleetFeedRowPlace = (): FleetFeedRowPlace | null => useSyncExternalStore(listeners.subscribe, read, read);

/** 한 섹션(또는 섹션 없는 한 줄)의 차례에 이 줄을 끼운다. 곁에 있던 줄이 사라졌으면 그 섹션의 끝에 선다. */
export function withFleetFeedRow(keys: readonly string[], place: FleetFeedRowPlace | null): readonly string[] {
  if (!place) return [FLEET_FEED_ROW, ...keys];
  const at = place.targetId === null ? -1 : keys.indexOf(place.targetId);
  const index = at < 0 ? keys.length : at + Number(place.after);
  return [...keys.slice(0, index), FLEET_FEED_ROW, ...keys.slice(index)];
}

/** 이 줄이 낀 차례에서 그 자리를 곁의 줄로 적는다. 아래 줄을 먼저 본다. */
export function placeInRow(shown: readonly string[], sectionId: string | null): FleetFeedRowPlace {
  const at = shown.indexOf(FLEET_FEED_ROW);
  const next = shown[at + 1];
  const before = shown[at - 1];
  return next !== undefined ? { sectionId, targetId: next, after: false } : { sectionId, targetId: before ?? null, after: before !== undefined };
}

/** 보이는 차례에서 `source`를 놓은 자리로 옮긴다. `target`이 없으면 끝이다. */
export function moveShownRow(shown: readonly string[], source: string, target: string | undefined, after: boolean): readonly string[] {
  const rest = shown.filter((key) => key !== source);
  const at = target === undefined ? -1 : rest.indexOf(target);
  const index = at < 0 ? rest.length : at + Number(after);
  return [...rest.slice(0, index), source, ...rest.slice(index)];
}

/** 서버의 배치는 이 줄을 모른다. 옮긴 줄의 자리를 이 줄이 아닌 가장 가까운 줄로 말한다. */
export function nearestPlacedRow(shown: readonly string[], source: string): { readonly targetId: string; readonly after: boolean } | null {
  const at = shown.indexOf(source);
  const next = shown.slice(at + 1).find((key) => key !== FLEET_FEED_ROW);
  if (next !== undefined) return { targetId: next, after: false };
  const before = shown.slice(0, at).findLast((key) => key !== FLEET_FEED_ROW);
  return before === undefined ? null : { targetId: before, after: true };
}
