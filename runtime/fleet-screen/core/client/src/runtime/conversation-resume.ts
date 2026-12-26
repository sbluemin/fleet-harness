import type { ServerConnection } from "../../../../slots/index.js";
import type { KeyValueStore, ScreenStorage } from "./screen-storage.js";
import type { ScrollSnapshot } from "./scroll-memory.js";

const DRAFTS = "fleet-console.conversation.drafts";
const DELIVERIES = "fleet-console.conversation.deliveries";
const POSITIONS = "fleet-console.conversation.positions";
const OWNER = "fleet-console.conversation.owner";

export function clearConversationSession(storage: KeyValueStore) {
  for (const key of [DRAFTS, DELIVERIES, POSITIONS, OWNER]) storage.set(key, null);
}

// 연결 id로 나뉜 탭 저장소 안에서도 집 서버 교체와 인증 해제를 구분한다.
// 일시적인 연결 끊김이나 다른 서버로 화면을 옮기는 것만으로는 지우지 않는다.
export function createConversationSession(connection: ServerConnection, storage: KeyValueStore, screen: ScreenStorage) {
  const drafts = screen.boundedMap(storage, DRAFTS, 32);
  // 미확정 전송과 그 옆에서 쓰는 초안을 한 쌍으로 둔다. 일반 초안의 순환 한도로 밀어내지 않는다.
  const deliveries = screen.boundedMap(storage, DELIVERIES, 32);
  const pending = new Map<string, { delivery: string; draft: string | null }>();
  for (const [room, raw] of deliveries.entries()) {
    try {
      const pair = JSON.parse(raw);
      if (typeof pair?.delivery === "string" && (pair.draft === null || typeof pair.draft === "string")) pending.set(room, pair);
    } catch { /* 손상된 항목은 복원하지 않는다. */ }
  }
  // 이전 버전이 초안 목록에 둔 미확정 전송도 카드가 열리기 전에 찾는다.
  for (const [key, delivery] of drafts.entries()) {
    if (!key.startsWith("delivery:")) continue;
    const room = key.slice("delivery:".length);
    if (!pending.has(room)) pending.set(room, { delivery, draft: drafts.get(room) });
  }
  const positions = screen.boundedMap(storage, POSITIONS, 128);
  const listeners = new Set<() => void>();
  let owner = storage.get(OWNER);
  let disposed = false;
  const revoked = () => connection.status.get() === "unauthorized" || connection.status.get() === "closed" ||
    connection.access.get() === "monitoring";
  function sync() {
    const id = revoked() ? null : connection.contract.get()?.server.id;
    if (id === undefined || (id === owner && id !== null)) return;
    if (owner !== null || revoked()) {
      pending.clear();
      clearConversationSession(storage);
      for (const reset of listeners) reset();
    }
    owner = id;
    if (id) storage.set(OWNER, id);
  }
  sync();
  const subscriptions = [connection.status.subscribe(sync), connection.contract.subscribe(sync), connection.access.subscribe(sync)];
  const active = () => !disposed && !!owner && owner === connection.contract.get()?.server.id && !revoked();
  return {
    onReset(reset: () => void) {
      listeners.add(reset);
      return () => { listeners.delete(reset); };
    },
    readDelivery(room: string) {
      return active() ? pending.get(room)?.delivery ?? null : null;
    },
    saveDelivery(room: string, delivery: string | null) {
      if (!active()) return;
      const existing = pending.get(room);
      const draft = existing ? existing.draft : drafts.get(room);
      if (delivery) {
        const pair = { delivery, draft };
        pending.set(room, pair);
        deliveries.set(room, JSON.stringify(pair));
        if (draft) drafts.delete(room);
      } else {
        pending.delete(room);
        deliveries.delete(room);
        drafts.set(room, draft);
      }
      if (drafts.get("delivery:" + room)) drafts.delete("delivery:" + room);
    },
    readDraft(room: string) {
      if (!active()) return null;
      const pair = pending.get(room);
      return pair ? pair.draft : drafts.get(room);
    },
    saveDraft(room: string, draft: string | null) {
      if (!active()) return;
      const pair = pending.get(room);
      if (pair) {
        pair.draft = draft;
        deliveries.set(room, JSON.stringify(pair));
      } else drafts.set(room, draft);
    },
    readPosition(key: string): ScrollSnapshot | null {
      if (!active()) return null;
      try {
        const value = JSON.parse(positions.get(key) ?? "null");
        if (!Number.isFinite(value?.scrollTop) || !Number.isFinite(value.bottomDistance) ||
          typeof value.following !== "boolean" || (value.anchorKey != null && typeof value.anchorKey !== "string") ||
          (value.anchorOffset != null && !Number.isFinite(value.anchorOffset))) return null;
        return value;
      } catch { return null; }
    },
    savePosition(key: string, position: ScrollSnapshot | null) {
      if (active()) positions.set(key, position && !position.following ? JSON.stringify(position) : null);
    },
    dispose() {
      disposed = true;
      pending.clear();
      for (const unsubscribe of subscriptions) unsubscribe();
      listeners.clear();
    },
  };
}
