import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { AdmiralTalkEvent, AdmiralTalkForm } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";

import { bindAdmiralChat, setAdmiralComposing, type AdmiralChatRequest } from "../../../../features/admiral/client/admiral-state.js";
import { bindFlowWindow, closeCommandBoard } from "../../../../features/flow/client/command-board-store.js";
import { getConversationSurface, openConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { getConversationSubject } from "../../../../features/workbench/client/conversation/conversation-slots.js";
import { getActiveStageViewId, openStageView } from "../../../../features/workbench/client/conversation/stage-view-store.js";
import { focusObjective } from "../integration/store.js";
import { selectAdmiral, showConsoleChat } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useOptionalScreenSlots } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { DeskContext } from "./console-desk-context.js";
import { WindowChatContext } from "./window-chat-context.js";
import { leaveWorldForFlow, returnToWorldFromFlow } from "./flow-world-return.js";

/** 구성원 본문이나 도구처럼 채팅의 상대 선택 밖에서 플로우로 들어온 경우의 복귀 경로. */
function captureDestination(): () => void {
  const surface = getConversationSurface();
  const subjectId = getConversationSubject()?.id;
  const stage = getActiveStageViewId();
  return () => {
    if (surface) openConversationSurface(surface.surfaceId, surface.params, surface.server);
    else if (subjectId) focusObjective(subjectId, { keepBody: true });
    if (stage) openStageView(stage);
  };
}

/** 페이지와 창 모두 여기서 링크와 단축키를 받는다. `server`는 제독과 플로우가 사는 함대의 대표다. */
export function useConsoleChatBindings(
  server: ServerStore,
  send: (event: AdmiralTalkEvent) => void,
  form: AdmiralTalkForm = "chat",
  visible = true,
  sendInPage = send,
): void {
  const windowChat = useContext(WindowChatContext);
  const floating = windowChat !== null;
  const desk = useContext(DeskContext);
  const world = useProvidedFeatureRegistry()?.theWorld;
  const companion = useOptionalScreenSlots()?.shell.companion;
  const returnFromFlow = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (visible) return;
    returnFromFlow.current = null;
    // 물러나는 가운데 칸은 다 물러날 때까지 보던 플로우를 그대로 둔다.
    if (!desk) closeCommandBoard(server);
  }, [desk, server, visible]);

  useEffect(() => {
    if (!companion?.setWorldVisible || !world) return;
    let lastActive: boolean | undefined;
    let lastVisible: boolean | undefined;
    const sync = () => {
      const active = world.getContext() === "world";
      const visible = active && !document.hidden;
      if (lastVisible === visible && lastActive === active) return;
      lastVisible = visible;
      lastActive = active;
      companion.setWorldVisible?.(visible, active);
    };
    sync();
    const off = world.subscribeContext(sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      off();
      document.removeEventListener("visibilitychange", sync);
      companion.setWorldVisible?.(false, false);
    };
  }, [companion, world]);

  useLayoutEffect(() => {
    const open = (request: AdmiralChatRequest): void => {
      const { openMode, notice } = request;
      if (world?.getContext() === "world") {
        // 월드와 같은 화면 위에서 입안한다. 창 모양을 바꾸거나 월드를 내리지 않는다.
        if (openMode === "deck") {
          sendInPage({ type: "planning", on: true });
          return;
        }
        if (openMode === "plan") setAdmiralComposing("plan");
        world.openAdmiralCommandRoom();
        return;
      }
      showConsoleChat();
      selectAdmiral();
      closeCommandBoard(server);
      if (openMode === "deck") send({ type: "planning", on: true });
      else send({ type: "chat", ...(openMode ? { mode: openMode } : {}), ...(notice ? { notice } : {}) });
    };
    return bindAdmiralChat(open);
  }, [send, sendInPage, server, world]);

  useLayoutEffect(() => bindFlowWindow({
    canShow: () => {
      const status = server.connection.status.get();
      return status === "open" || status === "reconnecting";
    },
    isShown: () => visible && form === "chat" && world?.getContext() !== "world",
    show: () => {
      const fromWorld = world?.getContext() === "world";
      // 접혀 있던 가운데 칸을 플로우로 폈으면 돌아갈 화면이 없다.
      returnFromFlow.current = !visible && !fromWorld && !(desk && !desk.center) ? captureDestination() : null;
      if (!visible || fromWorld) showConsoleChat();
      if (returnFromFlow.current) selectAdmiral();
      if (fromWorld) leaveWorldForFlow();
      if (form !== "chat") send({ type: "flow" });
    },
    close: () => {
      const restore = returnFromFlow.current;
      if (desk && !restore) {
        returnFromFlow.current = null;
        // 보던 플로우는 칸이 다 물러난 뒤에 걷힌다.
        if (!returnToWorldFromFlow()) desk.setOpen({ center: false });
        return;
      }
      closeCommandBoard(server);
      returnFromFlow.current = null;
      if (restore) restore();
      else if (!returnToWorldFromFlow() && floating) send({ type: "close" });
    },
  }), [desk, floating, form, send, server, visible, world]);
}
