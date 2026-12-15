import { useEffect, useRef } from "react";

import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation.js";
import { commodoreListLoaded, useCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { useOptionalActiveServerStore } from "../runtime/screen-context.js";
import { focusObjective } from "./store.js";
import type { ConsoleState } from "./types.js";

function consumeConversationAddress(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("op");
  url.searchParams.delete("dest");
  window.history.replaceState(window.history.state, "", url);
}

function readCommodoreDestId(search: string): string | null {
  const raw = new URLSearchParams(search).get("dest");
  if (!raw || !raw.startsWith("plugin:commodore")) return null;
  const qIndex = raw.indexOf("?");
  if (qIndex < 0) return null;
  return new URLSearchParams(raw.slice(qIndex + 1)).get("commodoreId");
}

/**
 * URL에 실린 대화 주소(`?op=` 또는 옛 `?dest=plugin:commodore?...`)를 기존 열기 경로에 넘긴 뒤 거둔다.
 * 진입 시 주소만 한 번 읽으며 이후 탐색을 옛 주소에 묶지 않는다.
 */
export function useDesktopConversationAddress(state: ConsoleState): void {
  const commodores = useCommodoreList();
  const activeServerKey = useOptionalActiveServerStore()?.id ?? "__standalone__";
  const entry = useRef<string | null>(typeof window === "undefined" ? null : window.location.search);
  const prevServerKeyRef = useRef(activeServerKey);
  if (prevServerKeyRef.current !== activeServerKey) {
    prevServerKeyRef.current = activeServerKey;
    entry.current = null;
  }
  useEffect(() => {
    if (entry.current === null || !state.bootstrapped) return;
    const search = entry.current;
    // 들어선 뒤 다른 쪽이 주소를 바꿨으면 그 주소는 이 훅의 것이 아니다.
    if (window.location.search !== search) { entry.current = null; return; }
    const commodoreId = readCommodoreDestId(search);
    if (commodoreId !== null) {
      if (!commodoreListLoaded()) return;
      entry.current = null;
      if (commodores.some((row) => row.commodoreId === commodoreId) && openCommodoreConversation(commodoreId)) consumeConversationAddress();
      return;
    }
    if (!state.objectiveRecordsHydrated) return;
    entry.current = null;
    const objectiveId = new URLSearchParams(search).get("op");
    if (objectiveId && state.objectiveRecords.some((record) => record.id === objectiveId)) {
      focusObjective(objectiveId);
      consumeConversationAddress();
    }
  }, [commodores, state.bootstrapped, state.objectiveRecords, state.objectiveRecordsHydrated]);
}
