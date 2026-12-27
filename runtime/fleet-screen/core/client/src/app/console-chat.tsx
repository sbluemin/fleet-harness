import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import { openConsoleArchive } from "../../../../features/settings/client/settings-door.js";
import { openWholeCommandBoard } from "../../../../features/workspace/client/command-board/command-board-store.js";
import { showConsoleChat } from "../../../../features/workspace/client/conversation/show-console-chat.js";
import { useConsoleState } from "../hooks/use-store.js";
import { useConsoleLocale } from "../i18n/index.js";
import { ConversationPresenceSurface, useOptionalActiveServerStore, useServerRegistry } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { CompanionAdmiralChat } from "./companion-admiral.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";
import { useConsoleChatBindings } from "./console-chat-bindings.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./companion-chat.css";

export function ConsoleChat({ visible }: { readonly visible: boolean }) {
  const server = useOptionalActiveServerStore();
  return server ? <ServerChat key={server.id} server={server} visible={visible} /> : null;
}

/** 페이지에는 접어 둘 창이 없으므로 갑판에서 돌아오면 대화가 다시 보인다. */
function createPageTalk() {
  const store = createAdmiralTalkStore({});
  store.send({ type: "chat", mode: "chat" });
  return store;
}

function ServerChat({ server, visible }: { readonly server: ServerStore; readonly visible: boolean }) {
  const windowChat = useContext(WindowChatContext);
  const [page] = useState(createPageTalk);
  const pageTalk = useSyncExternalStore(page.subscribe, page.get, page.get);
  const send = windowChat?.host.onTalk ?? page.send;
  const talk = windowChat ? windowChat.talk : pageTalk;
  const form = talk?.form ?? "away";
  const theme = useConsoleState().activeTheme;
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  const registry = useServerRegistry();
  const select = useCallback((id: string) => registry.select(id), [registry]);
  useConsoleChatBindings(server, send, form, visible, page.send);
  const enlarge = windowChat?.enlarge;
  const onEnlarge = windowChat?.host.onEnlarge;
  const flowNavigation = useMemo(() => ({
    openArchive: openConsoleArchive,
    enlarge: enlarge && onEnlarge ? { on: enlarge === "on", toggle: () => onEnlarge(enlarge !== "on") } : undefined,
  }), [enlarge, onEnlarge]);

  const nonce = windowChat?.talk?.selectionNonce;
  useLayoutEffect(() => {
    if (nonce !== undefined && form === "chat") showConsoleChat();
  }, [form, nonce]);

  useLayoutEffect(() => {
    if (!windowChat && form === "away") send({ type: "chat", mode: "chat" });
  }, [form, send, windowChat]);

  if (pageTalk.form === "deck") return <PageDeck send={page.send} theme={theme} language={language} />;
  if (!talk || form === "away") return null;
  const chat = (
    <ConversationPresenceSurface.Provider value={visible && windowChat ? "companion" : visible ? "flow" : null}>
      <CompanionAdmiralChat
        visible={visible || form === "quick"}
        server={server}
        language={language}
        theme={theme}
        talk={talk}
        onTalk={send}
        onReady={windowChat?.host.onReady}
        onSelectServer={windowChat?.host.onSelectServer ?? select}
        onQuickHeight={windowChat?.onQuickHeight}
        quickClosing={windowChat?.quickClosing}
        admiralSide={windowChat?.quickSide}
        flowRequest={windowChat?.flowRequest ?? null}
        flowNavigation={flowNavigation}
      />
    </ConversationPresenceSurface.Provider>
  );
  if (!windowChat) return <div className="companion-chat-shell" data-form={form}>{chat}</div>;
  return chat;
}

function PageDeck({ send, theme, language }: {
  readonly send: (event: AdmiralTalkEvent) => void;
  readonly theme: "light" | "dark";
  readonly language: "ko" | "en";
}) {
  const { width, height } = useConsoleAreaRect();
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) send({ type: "close" });
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [send]);
  return (
    <PopupPortal mode="modal">
      <div className="companion-deck" data-world-overlay="">
        <AdmiralDeck
          open
          area={{ width, height }}
          anchor={null}
          language={language}
          tone={theme}
          onTalk={send}
          onGone={() => send({ type: "chat" })}
          onOpenFlow={() => {
            send({ type: "chat" });
            openWholeCommandBoard();
          }}
        />
      </div>
    </PopupPortal>
  );
}
