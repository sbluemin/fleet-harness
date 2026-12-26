import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";

import { bindAdmiralChat, setAdmiralComposing, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { bindFlowWindow, closeCommandBoard, isCommandBoardOpen } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { getConversationSurface } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { getActiveStageViewId } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { getState } from "../integration/store.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";

/** three.js와 대화창은 첫 화면이 선 뒤에 읽는다. */
const ConsoleAdmiralLayer = lazy(() => import("./console-admiral-layer.js"));
const ConsoleFlowDoor = lazy(() => import("./console-flow-door.js"));

/** 지금 가운데에 선 화면. 끊긴 사이 다른 곳으로 옮겼는지 견준다. */
const readScreen = (): string => JSON.stringify([
  location.pathname, getActiveStageViewId(), getConversationSurface(), getState().activeObjectiveId,
]);

/**
 * 콘솔 안의 제독. 바탕화면 컴패니언의 아바타와 대화창을 콘솔 화면 위에 그대로 세운다.
 * 콘솔 창이 떠 있는 동안 바탕화면 컴패니언은 스스로 숨는다.
 */
export function ConsoleAdmiralHost() {
  const server = useOptionalActiveServerStore();
  const status = useOptionalSlotValue(server?.connection.status ?? null, "closed");
  const settings = useGlobalSettingsStore().state;
  const enabled = settings?.experiments.admiral === true;
  const theWorld = useProvidedFeatureRegistry()?.theWorld ?? null;
  const { installed } = useAdmiralSnapshot();
  /** 숨김은 저장하지 않는다. 다시 열거나 콘솔을 새로 고치면 돌아온다. */
  const [store] = useState(() => createAdmiralTalkStore({ hidden: false }));
  const ui = useSyncExternalStore(store.subscribe, store.get, store.get);
  const connectionId = server?.id ?? null;
  const reachable = server !== null && (status === "open" || status === "reconnecting");
  const reachableRef = useRef(reachable);
  reachableRef.current = reachable;
  const lastServer = useRef<ServerStore | null>(null);
  useEffect(() => {
    const previous = lastServer.current;
    lastServer.current = server;
    const { connectionId: before } = store.get();
    if (before === connectionId) return;
    // 플로우를 보다가 서버를 바꾸면 그 서버로 돌아와도 대화부터 보인다.
    if (previous) closeCommandBoard(previous);
    // 다른 서버에서 고른 것과 기다리던 답은 지금 서버의 제독에게 넘기지 않는다. 대화창은 열어 두고 대화부터 보인다.
    if (before !== null) store.send({ type: "server" });
    store.update({ connectionId });
  }, [connectionId, server, store]);

  useEffect(() => bindAdmiralChat(({ openMode, notice }) => {
    const inWorld = theWorld?.getContext() === "world";
    if (openMode === "deck") {
      if (!inWorld) store.update({ hidden: false });
      store.send({ type: "planning", on: true });
      return;
    }
    if (inWorld) {
      if (openMode === "plan") setAdmiralComposing("plan");
      theWorld?.openAdmiralCommandRoom();
      return;
    }
    store.update({ hidden: false });
    store.send({ type: "chat", ...(openMode ? { mode: openMode } : {}), ...(notice ? { notice } : {}) });
  }), [store, theWorld]);

  // 플로우는 이 대화창 안에 선다. ⌘B, 검색, 링크가 플로우를 열면 창을 띄운다.
  useEffect(() => bindFlowWindow({
    canShow: () => reachableRef.current,
    isShown: () => store.get().form === "chat",
    show: () => {
      store.update({ hidden: false });
      if (store.get().form !== "chat") store.send({ type: "flow" });
    },
    close: () => store.send({ type: "close" }),
  }), [store]);

  // 서버와 이을 수 없으면 창이 제독과 함께 물러난다. 다시 이어지면 보던 플로우가 그대로 돌아오되,
  // 그사이 사람이 다른 화면이나 월드로 옮겼으면 띄우지 않는다.
  const leftScreen = useRef<string | null>(null);
  useEffect(() => {
    if (!server) return;
    if (!reachable) {
      leftScreen.current ??= isCommandBoardOpen(server) && store.get().form === "chat" ? readScreen() : null;
      return;
    }
    const left = leftScreen.current;
    leftScreen.current = null;
    if (left === null || (left === readScreen() && theWorld?.getContext() !== "world")) return;
    closeCommandBoard(server);
    store.send({ type: "close" });
  }, [reachable, server, store, theWorld]);

  if (!server || !reachable) return null;
  // 제독을 모르는 옛 서버에는 플로우만 든 창과 그 창을 여는 단추를 세운다.
  if (settings && !enabled) {
    return (
      <FeatureErrorBoundary fallback={null}>
        <Suspense fallback={null}>
          <ConsoleFlowDoor key={server.id} server={server} store={store} ui={ui} />
        </Suspense>
      </FeatureErrorBoundary>
    );
  }
  if (!enabled || !installed) return null;
  return (
    <FeatureErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <ConsoleAdmiralLayer key={server.id} server={server} store={store} ui={ui} />
      </Suspense>
    </FeatureErrorBoundary>
  );
}
