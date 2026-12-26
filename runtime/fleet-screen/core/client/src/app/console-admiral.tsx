import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { FeatureErrorBoundary } from "@fleet-console/ui/react";

import { bindAdmiralChat, setAdmiralComposing, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { bindFlowWindow } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useOptionalActiveServerStore, useOptionalSlotValue } from "../runtime/screen-context.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";

/** three.js와 대화창은 첫 화면이 선 뒤에 읽는다. */
const ConsoleAdmiralLayer = lazy(() => import("./console-admiral-layer.js"));

/**
 * 콘솔 안의 제독. 바탕화면 컴패니언의 아바타와 대화창을 콘솔 화면 위에 그대로 세운다.
 * 콘솔 창이 떠 있는 동안 바탕화면 컴패니언은 스스로 숨는다.
 */
export function ConsoleAdmiralHost() {
  const server = useOptionalActiveServerStore();
  const status = useOptionalSlotValue(server?.connection.status ?? null, "closed");
  const enabled = useGlobalSettingsStore().state?.experiments.admiral === true;
  const theWorld = useProvidedFeatureRegistry()?.theWorld ?? null;
  const { installed } = useAdmiralSnapshot();
  /** 숨김은 저장하지 않는다. 다시 열거나 콘솔을 새로 고치면 돌아온다. */
  const [store] = useState(() => createAdmiralTalkStore({ hidden: false }));
  const ui = useSyncExternalStore(store.subscribe, store.get, store.get);
  const connectionId = server?.id ?? null;
  useEffect(() => {
    const { connectionId: before } = store.get();
    if (before === connectionId) return;
    // 다른 서버에서 고른 것과 기다리던 답은 지금 서버의 제독에게 넘기지 않는다. 대화창은 열어 두고 대화부터 보인다.
    if (before !== null) store.send({ type: "server" });
    store.update({ connectionId });
  }, [connectionId, store]);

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
    isShown: () => store.get().form === "chat",
    show: () => {
      store.update({ hidden: false });
      if (store.get().form !== "chat") store.send({ type: "flow" });
    },
    close: () => store.send({ type: "close" }),
  }), [store]);

  if (!server || !enabled || !installed || (status !== "open" && status !== "reconnecting")) return null;
  return (
    <FeatureErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <ConsoleAdmiralLayer key={server.id} server={server} store={store} ui={ui} />
      </Suspense>
    </FeatureErrorBoundary>
  );
}
