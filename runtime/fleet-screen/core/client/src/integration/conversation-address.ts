import { useContext, useEffect, useRef } from "react";

import { useAdmiralSettled } from "../../../../features/admiral/client/admiral-state.js";
import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation.js";
import { commodoreListLoaded, serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { GLOBAL_PLUGINS_STAGE_ID } from "../../../../features/commodore/client/commodore-plugins.js";
import { closeCommandBoard, isCommandBoardOpen, openCommandBoard, subscribeCommandBoard } from "../../../../features/flow/client/command-board-store.js";
import { MODELS_STAGE_ID } from "../../../../features/models/client/models-page-nav.js";
import { getConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { closeStageView, getActiveStageViewId, openStageView, subscribeStageView } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { WindowChatContext } from "../app/window-chat-context.js";
import { readDestinationFromUrl } from "../chrome/mobile/mobile-store.js";
import { getFleetLead, getFleetMachines, onEveryMachine, useFleetLead } from "../runtime/fleet.js";
import { useOptionalSlotValue } from "../runtime/screen-context.js";
import { applySearchParams, subscribeConsoleLocation } from "./console-location.js";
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

export type DesktopViewId = "flow" | "models" | "plugins";

const VIEW_PARAM = "view";

export function parseDesktopViewParam(raw: string | null): DesktopViewId | null {
  return raw === "flow" || raw === "models" || raw === "plugins" ? raw : null;
}

export function readDesktopViewFromSearch(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): DesktopViewId | null {
  return parseDesktopViewParam(new URLSearchParams(search).get(VIEW_PARAM));
}

function readCurrentDesktopView(): DesktopViewId | null {
  const stage = getActiveStageViewId();
  if (stage === MODELS_STAGE_ID) return "models";
  if (stage === GLOBAL_PLUGINS_STAGE_ID) return "plugins";
  if (isCommandBoardOpen()) return "flow";
  return null;
}

function applyDesktopViewToStores(view: DesktopViewId | null): boolean {
  if (view === "models") {
    closeCommandBoard();
    return openStageView(MODELS_STAGE_ID);
  }
  if (view === "plugins") {
    closeCommandBoard();
    return openStageView(GLOBAL_PLUGINS_STAGE_ID);
  }
  if (view === "flow") {
    closeStageView();
    return openCommandBoard();
  }
  closeStageView();
  closeCommandBoard();
  return true;
}

/**
 * 데스크톱 메인 콘솔(`/objectives`)의 독립 화면(플로우·모델·플러그인)을 URL 쿼리(`?view=`)와 브라우저 히스토리에 동기화한다.
 *
 * - 대화에서 독립 화면으로 들어설 때만 히스토리를 쌓고(`push`), 독립 화면끼리 옮기거나 닫을 때는 현재 항목을 덮는다(`replace`) —
 *   닫기 버튼이나 대화로 돌아가기로 닫은 화면이 뒤로 가기나 새로고침에서 다시 나오지 않는다.
 * - 모르는 `view` 값은 무시하고 평소 화면을 보인다.
 * - 모바일 배치와 고정 문서 컴패니언 창(`WindowChatContext`)은 건드리지 않는다.
 */
export function useDesktopViewHistory(): void {
  const mode = useViewMode().effective;
  const windowChat = useContext(WindowChatContext);
  const lead = useFleetLead();
  const admiral = useAdmiralSettled();
  const leadStatus = useOptionalSlotValue(lead?.connection.status ?? null, "open");
  const active = mode === "desktop" && windowChat === null;
  // 복원된 대화가 있을 때는 제독 통합 채팅이 자리 잡은 뒤 플로우를 열어 기존 대화를 덮지 않는다.
  const hasRestoredSurface = getConversationSurface() !== null;
  const flowReady = (leadStatus === "open" || leadStatus === "reconnecting")
    && (admiral.installed || admiral.loaded || !hasRestoredSurface);
  const flowReadyRef = useRef(flowReady);
  flowReadyRef.current = flowReady;
  const retryInitialRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!active || typeof window === "undefined") {
      retryInitialRef.current = null;
      return undefined;
    }

    let disposed = false;
    let applyingFromUrl = false;
    let writingUrl = false;
    let pendingSync = false;
    let pendingInitialView: DesktopViewId | null = null;
    let lastObservedSearch = window.location.search;

    const applyUrlView = (target: DesktopViewId | null): void => {
      if (target === "flow" && !flowReadyRef.current) {
        pendingInitialView = "flow";
        return;
      }
      applyingFromUrl = true;
      let applied = false;
      try {
        applied = applyDesktopViewToStores(target);
      } finally {
        applyingFromUrl = false;
      }
      pendingInitialView = target !== null && !applied ? target : null;
    };

    const syncUrlToStore = (): void => {
      pendingSync = false;
      if (disposed || applyingFromUrl) return;
      const storeView = readCurrentDesktopView();
      const urlView = readDesktopViewFromSearch(window.location.search);
      // 초기 주소 복원을 기다리는 동안에는 주소를 지우지 않는다.
      if (pendingInitialView !== null && storeView === null && urlView === pendingInitialView) return;
      if (storeView !== null && storeView === pendingInitialView) pendingInitialView = null;
      if (storeView === urlView) return;
      const replace = urlView !== null || storeView === null;
      writingUrl = true;
      try {
        applySearchParams({ [VIEW_PARAM]: storeView }, replace);
      } finally {
        writingUrl = false;
        lastObservedSearch = window.location.search;
      }
    };

    const scheduleStoreSync = (): void => {
      if (applyingFromUrl || pendingSync) return;
      pendingSync = true;
      queueMicrotask(() => {
        if (!disposed) syncUrlToStore();
      });
    };

    const onLocationChange = (): void => {
      if (applyingFromUrl || writingUrl) return;
      const currentSearch = window.location.search;
      if (currentSearch === lastObservedSearch) return;
      lastObservedSearch = currentSearch;
      const urlView = readDesktopViewFromSearch(currentSearch);
      pendingInitialView = null;
      if (urlView === readCurrentDesktopView()) return;
      applyUrlView(urlView);
    };

    const retryPendingInitial = (): void => {
      if (pendingInitialView === null) return;
      if (readDesktopViewFromSearch(window.location.search) !== pendingInitialView) {
        pendingInitialView = null;
        return;
      }
      applyUrlView(pendingInitialView);
    };
    retryInitialRef.current = retryPendingInitial;

    const cancelPendingOnInput = (event: Event): void => {
      if (pendingInitialView === null) return;
      if (event instanceof KeyboardEvent && (event.metaKey || event.ctrlKey || ["Meta", "Control", "Shift", "Alt"].includes(event.key))) return;
      pendingInitialView = null;
    };

    const initialUrlView = readDesktopViewFromSearch(window.location.search);
    const initialStoreView = readCurrentDesktopView();
    if (initialUrlView !== null) {
      if (initialStoreView !== initialUrlView) applyUrlView(initialUrlView);
    } else if (initialStoreView !== null) {
      scheduleStoreSync();
    }

    const offs = [
      subscribeStageView(scheduleStoreSync),
      subscribeCommandBoard(scheduleStoreSync),
      subscribeConsoleLocation(onLocationChange),
    ];
    window.addEventListener("pointerdown", cancelPendingOnInput, true);
    window.addEventListener("keydown", cancelPendingOnInput, true);

    return () => {
      disposed = true;
      if (retryInitialRef.current === retryPendingInitial) retryInitialRef.current = null;
      window.removeEventListener("pointerdown", cancelPendingOnInput, true);
      window.removeEventListener("keydown", cancelPendingOnInput, true);
      for (const off of offs) off();
    };
  }, [active, lead]);

  useEffect(() => {
    if (active && flowReady) retryInitialRef.current?.();
  }, [active, flowReady]);
}
