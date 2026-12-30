import { useEffect, useRef } from "react";

import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation.js";
import { commodoreListLoaded, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { readDestinationFromUrl } from "../chrome/mobile/mobile-store.js";
import { getFleetLead, getFleetMachines, onEveryMachine } from "../runtime/fleet.js";
import { focusObjective, getServerConsoleState, machineOfObjective, subscribeServerConsoleState } from "./store.js";
import { useViewMode } from "./view-mode-store.js";

function consumeConversationAddress(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("op");
  url.searchParams.delete("dest");
  window.history.replaceState(window.history.state, "", url);
}

/**
 * 폰에서 복사한 대화 주소를 데스크톱의 기존 열기 경로에 넘긴 뒤 거둔다. 이후 탐색을 옛 주소에 묶지 않는다.
 * 데스크톱에 들어설 때의 주소만 한 번 읽는다 — 그 뒤 화면이 주소에 적는 목적지(새 사령관 등)는 그 쓰는 쪽의 것이라 여기서 따라가거나 지우지 않는다.
 */
export function useDesktopConversationAddress(): void {
  const mode = useViewMode().effective;
  // 데스크톱에 들어설 때 주소의 query. 적용했거나 적용할 것이 없으면 null.
  const entry = useRef<string | null>(null);
  const wasDesktop = useRef(false);
  if (mode === "desktop" && !wasDesktop.current) entry.current = typeof window === "undefined" ? null : window.location.search;
  wasDesktop.current = mode === "desktop";
  useEffect(() => {
    if (mode !== "desktop" || entry.current === null) return undefined;
    const apply = (): void => {
      const search = entry.current;
      if (search === null) return;
      // 여는 동안 오는 소식으로 같은 주소를 다시 열지 않는다.
      entry.current = null;
      entry.current = applyAddress(search);
    };
    // 주소의 대화는 어느 머신의 것인지 모른다. 그 대화를 가진 머신이 목록을 읽을 때까지 기다린다.
    const offs = [onEveryMachine((server) => subscribeServerConsoleState(server, apply)), subscribeCommodoreList(apply)];
    apply();
    return () => { for (const off of offs) off(); };
  }, [mode]);
}

/** 주소의 대화를 연다. 아직 판단할 수 없으면 주소를 그대로, 끝났으면 null을 돌려준다. */
function applyAddress(search: string): string | null {
  // 들어선 뒤 다른 쪽이 주소를 바꿨으면 그 주소는 이 훅의 것이 아니다.
  if (window.location.search !== search) return null;
  if (!getServerConsoleState(getFleetLead()).bootstrapped) return search;
  // 꺼진 머신은 기다리지 않는다. 나중에 켜졌을 때 보던 대화를 바꾸지 않는다.
  const machines = getFleetMachines().filter((server) => ["open", "connecting"].includes(server.connection.status.get()));
  const destination = readDestinationFromUrl();
  // 사령관 목적지는 폰에서도 Objective보다 먼저 선다. 옛 주소에 op가 남아 있어도 같은 대화다.
  if (destination.kind === "plugin" && destination.entryId === "commodore") {
    const id = destination.params?.commodoreId;
    if (id && serverOfCommodore(id)) {
      if (openCommodoreConversation(id)) consumeConversationAddress();
      return null;
    }
    return machines.every(commodoreListLoaded) ? null : search;
  }
  const objectiveId = new URLSearchParams(search).get("op");
  if (!objectiveId) return null;
  if (machineOfObjective(objectiveId)) {
    focusObjective(objectiveId);
    consumeConversationAddress();
    return null;
  }
  return machines.every((server) => getServerConsoleState(server).objectiveRecordsHydrated) ? null : search;
}
