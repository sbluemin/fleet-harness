import { useSyncExternalStore } from "react";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { DEFAULT_FLEET_FEED_FILTERS, FLEET_FEED_VIEWS, readFleetFeedFilters, toggleFleetFeedTopic, type FleetFeedFilters, type FleetFeedTopic, type FleetFeedView } from "../shared/feed.js";

/** 볼 것의 선택. 이 기기에 남기고 더 월드, 콘솔, 바탕화면이 함께 쓴다. 찾는 말은 화면마다 따로라 여기 두지 않는다. */
const KEY = "fleet.feed.view.v1";
/** 전체 채팅이 더 월드에만 있을 때의 저장값. 처음 한 번 이어받고, 월드는 자기 크기와 바탕만 계속 여기에 둔다. */
const WORLD_KEY = "fleet.theWorld.chatPrefs.v3";

export interface FleetFeedPrefs {
  readonly view: FleetFeedView;
  readonly filters: FleetFeedFilters;
}

const listeners = createListenerSet();
let held: FleetFeedPrefs | null = null;

const parse = (raw: string | null | undefined): Record<string, unknown> | null => {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

function load(): FleetFeedPrefs {
  try {
    const storage = getOptionalScreenStorage()?.device;
    const saved = parse(storage?.get(KEY));
    if (saved) {
      return { view: FLEET_FEED_VIEWS.find((view) => view === saved.view) ?? "all", filters: readFleetFeedFilters(saved.filters) };
    }
    const first: FleetFeedPrefs = { view: "all", filters: readFleetFeedFilters(parse(storage?.get(WORLD_KEY))?.filters) };
    // 바로 옮겨 적는다. 월드가 자기 저장값을 새로 적으면 거기에는 볼 것이 남지 않는다.
    storage?.set(KEY, JSON.stringify(first));
    return first;
  } catch {
    return { view: "all", filters: DEFAULT_FLEET_FEED_FILTERS };
  }
}

export const readFleetFeedPrefs = (): FleetFeedPrefs => held ??= load();

function save(next: FleetFeedPrefs): void {
  held = next;
  try { getOptionalScreenStorage()?.device.set(KEY, JSON.stringify(next)); } catch { /* 저장소가 막혀 있어도 이 화면에서는 고른 대로 보인다. */ }
  listeners.emit();
}

export const setFleetFeedView = (view: FleetFeedView): void => { if (readFleetFeedPrefs().view !== view) save({ ...readFleetFeedPrefs(), view }); };
export const toggleFleetFeedPref = (view: FleetFeedView, topic: FleetFeedTopic): void => {
  const prefs = readFleetFeedPrefs();
  save({ ...prefs, filters: toggleFleetFeedTopic(prefs.filters, view, topic) });
};
/** 여러 종류를 한꺼번에 켜거나 끈다. */
export const setFleetFeedTopics = (view: FleetFeedView, topics: readonly FleetFeedTopic[], on: boolean): void => {
  const prefs = readFleetFeedPrefs();
  save({ ...prefs, filters: { ...prefs.filters, [view]: { ...prefs.filters[view], ...Object.fromEntries(topics.map((topic) => [topic, on])) } } });
};
export const resetFleetFeedView = (view: FleetFeedView): void => {
  const prefs = readFleetFeedPrefs();
  save({ ...prefs, filters: { ...prefs.filters, [view]: DEFAULT_FLEET_FEED_FILTERS[view] } });
};

export const subscribeFleetFeedPrefs = listeners.subscribe;
export const useFleetFeedPrefs = (): FleetFeedPrefs => useSyncExternalStore(listeners.subscribe, readFleetFeedPrefs, readFleetFeedPrefs);
