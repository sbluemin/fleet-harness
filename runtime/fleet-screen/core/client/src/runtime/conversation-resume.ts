import type { ServerConnection } from "../../../../slots/index.js";
import type { KeyValueStore, ScreenStorage } from "./screen-storage.js";
import type { ScrollSnapshot } from "./scroll-memory.js";

const DRAFTS = "fleet-console.conversation.drafts";
const POSITIONS = "fleet-console.conversation.positions";
const OWNER = "fleet-console.conversation.owner";

export function clearConversationSession(storage: KeyValueStore) {
  for (const key of [DRAFTS, POSITIONS, OWNER]) storage.set(key, null);
}

// 연결 id로 나뉜 탭 저장소 안에서도 집 서버 교체와 인증 해제를 구분한다.
// 일시적인 연결 끊김이나 다른 서버로 화면을 옮기는 것만으로는 지우지 않는다.
export function createConversationSession(connection: ServerConnection, storage: KeyValueStore, screen: ScreenStorage) {
  const drafts = screen.boundedMap(storage, DRAFTS, 32);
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
    readDraft(key: string) { return active() ? drafts.get(key) : null; },
    saveDraft(key: string, value: string | null) {
      if (active()) drafts.set(key, value);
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
      for (const unsubscribe of subscriptions) unsubscribe();
      listeners.clear();
    },
  };
}
