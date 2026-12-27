import { useEffect, useLayoutEffect } from "react";
import type { AdmiralTalkEvent, AdmiralTalkForm } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import { bindAdmiralChat, setAdmiralComposing } from "../../../../features/admiral/client/admiral-state.js";
import { bindFlowWindow, closeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { showConsoleChat } from "../../../../features/workspace/client/conversation/show-console-chat.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useOptionalScreenSlots } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { leaveWorldForFlow, returnToWorldFromFlow } from "./flow-world-return.js";

/** 페이지와 창 모두 지금 보고 있는 서버의 대화에서 링크와 단축키를 받는다. */
export function useConsoleChatBindings(
  server: ServerStore,
  send: (event: AdmiralTalkEvent) => void,
  form: AdmiralTalkForm = "chat",
  visible = true,
): void {
  const world = useProvidedFeatureRegistry()?.theWorld;
  const companion = useOptionalScreenSlots()?.shell.companion;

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

  useLayoutEffect(() => bindAdmiralChat(({ openMode, notice }) => {
    if (openMode !== "deck" && world?.getContext() === "world") {
      if (openMode === "plan") setAdmiralComposing("plan");
      world.openAdmiralCommandRoom();
      return;
    }
    showConsoleChat();
    closeCommandBoard(server);
    if (openMode === "deck") send({ type: "planning", on: true });
    else send({ type: "chat", ...(openMode ? { mode: openMode } : {}), ...(notice ? { notice } : {}) });
  }), [send, server, world]);

  useLayoutEffect(() => bindFlowWindow({
    canShow: () => {
      const status = server.connection.status.get();
      return status === "open" || status === "reconnecting";
    },
    isShown: () => visible && form === "chat" && world?.getContext() !== "world",
    show: () => {
      const fromWorld = world?.getContext() === "world";
      showConsoleChat();
      if (fromWorld) leaveWorldForFlow();
      if (form !== "chat") send({ type: "flow" });
    },
    close: () => {
      closeCommandBoard(server);
      returnToWorldFromFlow();
    },
  }), [form, send, server, visible, world]);
}
