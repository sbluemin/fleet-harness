import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { AdmiralTalkEvent, AdmiralTalkForm } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import { bindAdmiralChat, setAdmiralComposing, type AdmiralChatRequest } from "../../../../features/admiral/client/admiral-state.js";
import { bindFlowWindow, closeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { getConversationSurface, openConversationSurface } from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { getConversationSubject } from "../../../../features/workspace/client/conversation/conversation-slots.js";
import { getActiveStageViewId, openStageView } from "../../../../features/workspace/client/conversation/stage-view-store.js";
import { showLeadAdmiral } from "../integration/fleet-lead-view.js";
import { focusObjective } from "../integration/store.js";
import { getFleetLead } from "../runtime/fleet-lead.js";
import { selectAdmiral, showConsoleChat } from "../../../../features/workspace/client/conversation/show-console-chat.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useOptionalScreenSlots } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { WindowChatContext } from "./window-chat-context.js";
import { leaveWorldForFlow, returnToWorldFromFlow } from "./flow-world-return.js";

/** 다른 머신을 보다가 제독을 불렀을 때, 대표의 대화창이 이어서 열 요청. */
let waiting: { readonly request: AdmiralChatRequest; readonly at: number } | null = null;
/** 대표가 끊겨 있으면 대화창이 서지 않는다. 한참 뒤에 이어졌을 때 갑자기 열지 않는다. */
const WAIT_LIMIT_MS = 10_000;

/** 구성원 본문이나 도구처럼 채팅의 상대 선택 밖에서 플로우로 들어온 경우의 복귀 경로. */
function captureDestination(server: ServerStore): () => void {
  const surface = getConversationSurface(server);
  const subjectId = getConversationSubject()?.id;
  const stage = getActiveStageViewId();
  return () => {
    if (surface) openConversationSurface(surface.surfaceId, surface.params, server);
    else if (subjectId) focusObjective(subjectId, { keepBody: true });
    if (stage) openStageView(stage);
  };
}

/** 페이지와 창 모두 지금 보고 있는 서버의 대화에서 링크와 단축키를 받는다. */
export function useConsoleChatBindings(
  server: ServerStore,
  send: (event: AdmiralTalkEvent) => void,
  form: AdmiralTalkForm = "chat",
  visible = true,
  sendInPage = send,
): void {
  const floating = useContext(WindowChatContext) !== null;
  const world = useProvidedFeatureRegistry()?.theWorld;
  const companion = useOptionalScreenSlots()?.shell.companion;
  const returnFromFlow = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!visible) {
      returnFromFlow.current = null;
      closeCommandBoard(server);
    }
  }, [server, visible]);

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
      if (getFleetLead() !== server) {
        // 제독은 함대의 대표에 있다. 대표의 대화창이 선 다음에 연다.
        waiting = { request, at: Date.now() };
        showConsoleChat();
        showLeadAdmiral();
        return;
      }
      showConsoleChat();
      selectAdmiral();
      closeCommandBoard(server);
      if (openMode === "deck") send({ type: "planning", on: true });
      else send({ type: "chat", ...(openMode ? { mode: openMode } : {}), ...(notice ? { notice } : {}) });
    };
    const off = bindAdmiralChat(open);
    if (waiting && getFleetLead() === server) {
      const { request, at } = waiting;
      waiting = null;
      if (Date.now() - at < WAIT_LIMIT_MS) open(request);
    }
    return off;
  }, [send, sendInPage, server, world]);

  useLayoutEffect(() => bindFlowWindow({
    canShow: () => {
      const status = server.connection.status.get();
      return status === "open" || status === "reconnecting";
    },
    isShown: () => visible && form === "chat" && world?.getContext() !== "world",
    show: () => {
      const fromWorld = world?.getContext() === "world";
      returnFromFlow.current = !visible && !fromWorld ? captureDestination(server) : null;
      if (!visible || fromWorld) showConsoleChat();
      if (returnFromFlow.current) selectAdmiral();
      if (fromWorld) leaveWorldForFlow();
      if (form !== "chat") send({ type: "flow" });
    },
    close: () => {
      closeCommandBoard(server);
      const restore = returnFromFlow.current;
      returnFromFlow.current = null;
      if (restore) restore();
      else if (!returnToWorldFromFlow() && floating) send({ type: "close" });
    },
  }), [floating, form, send, server, visible, world]);
}
