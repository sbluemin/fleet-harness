import { useSyncExternalStore } from "react";
import { fleetCommodores } from "../../../core/client/src/integration/fleet-read.js";
import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { subscribeUnreadCommodores, unreadCommodores } from "../../commodore/client/commodore-reads.js";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";

/**
 * 어디까지 읽었는지와, 화면을 열지 않아도 보이는 마지막 말. 기록을 모으지 않고 사령관 목록의 요약만 읽어 전체 채팅을 안 쓰는 사람에게 짐이 되지 않는다.
 * 읽은 곳은 시각으로 남긴다. 여러 기록을 모은 줄에는 한 줄로 이어진 번호가 없다.
 */
const KEY = "fleet.feed.readAt.v1";
const listeners = createListenerSet();
let readAt: number | null = null;

const now = (): number => {
  if (readAt !== null) return readAt;
  let saved = Number.NaN;
  try { saved = Number(getOptionalScreenStorage()?.device.get(KEY) ?? Number.NaN); } catch { /* 저장소를 쓸 수 없으면 지금부터 센다. */ }
  // 처음 만나는 사람에게 지난 말 전부를 새 말이라고 하지 않는다.
  if (Number.isFinite(saved) && saved > 0) readAt = saved;
  else write(Date.now());
  return readAt!;
};

function write(at: number): void {
  readAt = at;
  try { getOptionalScreenStorage()?.device.set(KEY, String(at)); } catch { /* 이 화면에서는 읽은 곳을 기억한다. */ }
}

export const readFleetFeedReadAt = now;
export function markFleetFeedRead(at: number): void {
  if (at <= now()) return;
  write(at);
  listeners.emit();
}
export const useFleetFeedReadAt = (): number => useSyncExternalStore(listeners.subscribe, now, now);

export interface FleetFeedGlance {
  /** 마지막으로 말한 사령관과 그 말. */
  readonly name: string;
  readonly text: string;
  readonly at: number;
}

/** 사령관이 마지막으로 한 말. 내가 한 말은 새 말이 아니다. */
const lastWords = (item: ReturnType<typeof fleetCommodores.get>[number]["item"]) =>
  item.lastResponse ?? (item.last?.from === "commodore" ? item.last : undefined);

let glanceRows: ReturnType<typeof fleetCommodores.get> | null = null;
let glance: FleetFeedGlance | null = null;
/** 목록 줄에 적는 마지막 말. 사령관이 한 말만 센다. */
export function readFleetFeedGlance(): FleetFeedGlance | null {
  const rows = fleetCommodores.get();
  if (rows === glanceRows) return glance;
  glanceRows = rows;
  glance = null;
  for (const { item } of rows) {
    const last = lastWords(item);
    if (last && last.at > (glance?.at ?? 0)) glance = { name: item.alias || item.label || item.commodoreId.slice(0, 8), text: previewPlainText(last.text), at: last.at };
  }
  return glance;
}
export const useFleetFeedGlance = (): FleetFeedGlance | null => useSyncExternalStore(fleetCommodores.subscribe, readFleetFeedGlance, readFleetFeedGlance);

/** 여기서도, 그 사령관과의 대화에서도 아직 읽지 않은 말이 있는가. 한쪽에서 읽었으면 새 말이 아니다. */
const unread = (): boolean => {
  const waiting = new Set(unreadCommodores().split(","));
  return fleetCommodores.get().some(({ item }) => waiting.has(item.commodoreId) && (lastWords(item)?.at ?? 0) > now());
};
const subscribeUnread = (listener: () => void): (() => void) => {
  const offs = [listeners.subscribe(listener), fleetCommodores.subscribe(listener), subscribeUnreadCommodores(listener)];
  return () => { for (const off of offs) off(); };
};
export const hasUnreadFleetFeed = unread;
export const subscribeFleetFeedUnread = subscribeUnread;
/** 마지막으로 읽은 뒤에 새 말이 있는가. */
export const useFleetFeedUnread = (): boolean => useSyncExternalStore(subscribeUnread, unread, unread);
