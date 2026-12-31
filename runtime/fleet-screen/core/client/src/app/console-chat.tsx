import type { ReactNode } from "react";
import type { ConversationSurfaceSelection } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useConsoleAreaRect } from "@fleet-console/ui/console-area";
import { PopupPortal } from "@fleet-console/ui/popup-layer";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { waitPaintedThen } from "../../../../features/admiral/client/admiral-avatar-paint.js";
import { subscribeRingTone } from "../../../../features/admiral/client/ring/ring-theme.js";
import { AdmiralDeck } from "../../../../features/admiral/client/deck/admiral-deck.js";
import { openConsoleArchive } from "../../../../features/settings/client/settings-door.js";
import { openWholeCommandBoard, useCommandBoardOpen } from "../../../../features/flow/client/command-board-store.js";
import { selectAdmiral, showConsoleChat } from "../../../../features/workbench/client/conversation/show-console-chat.js";
import { useChromeState } from "../hooks/use-store.js";
import { useProvidedFeatureRegistry } from "../integration/feature-registry-context.js";
import { useConsoleLocale } from "../i18n/index.js";
import { useFleetLead } from "../runtime/fleet.js";
import { MachineScope, useMachine } from "../runtime/machine-scope.js";
import { ConversationPresenceSurface, useOptionalScreenSlots } from "../runtime/screen-context.js";
import type { ScreenWindowHost } from "../../../../slots/index.js";
import type { ServerStore } from "../runtime/server-store.js";
import { COMMODORE_SURFACE_ID } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { serverOfCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { CompanionAdmiralChat } from "./companion-admiral.js";
import { requestDesktopSide, runConsoleErrand } from "./desktop-side-requests.js";
import { CompanionCommodoreQuick } from "./companion-commodore-quick.js";
import { createAdmiralTalkStore } from "./companion-chat-target.js";
import { useConsoleChatBindings } from "./console-chat-bindings.js";
import { WindowChatContext } from "./window-chat-context.js";
import "./companion-chat.css";

/** 상대는 함대의 대화 선택 한 곳에서 정한다. 창, 페이지, 월드에서 돌아올 때 모두 같은 선택을 읽는다. */
export interface ChatDestination {
  readonly surface: ConversationSurfaceSelection | null;
  readonly objectiveId: string | null;
  readonly memberId: string | null;
  readonly objectiveBody: ReactNode;
  readonly tools: ReactNode;
}

interface ConsoleChatProps {
  readonly visible: boolean;
  readonly destination: ChatDestination;
}

/** 창마다 마지막으로 대화를 앞에 세운 선택. */
const shownSelections = new WeakMap<ScreenWindowHost, number>();

export function ConsoleChat(props: ConsoleChatProps) {
  const lead = useFleetLead();
  const conversation = useMachine();
  const windowChat = useContext(WindowChatContext);
  const host = windowChat?.host;
  const nonce = windowChat?.talk?.selectionNonce;
  const chatting = windowChat?.talk?.form === "chat";
  // 창이 채팅을 새로 골랐을 때만 보조 화면을 걷는다. 다른 함대로 가면 화면이 새로 서므로, 이미 따른 선택을 창에 적어 보던 월드를 내리지 않는다.
  useLayoutEffect(() => {
    if (!host || nonce === undefined || !chatting || shownSelections.get(host) === nonce) return;
    shownSelections.set(host, nonce);
    showConsoleChat();
    runConsoleErrand();
  }, [chatting, host, nonce]);
  return lead ? <MachineScope machine={lead}><FleetChat key={lead.id} server={lead} conversation={conversation} {...props} /></MachineScope> : null;
}

/** 페이지에는 접어 둘 창이 없으므로 갑판에서 돌아오면 대화가 다시 보인다. */
function createPageTalk() {
  const store = createAdmiralTalkStore({});
  store.send({ type: "chat", mode: "chat" });
  return store;
}

const FLOW_NAVIGATION = { openArchive: openConsoleArchive };

/** `server`는 함대의 대표다. 제독, 플로우, 갑판이 거기 산다. 연 대화는 `conversation`에 산다. */
function FleetChat({ server, conversation, visible, destination }: ConsoleChatProps & { readonly server: ServerStore; readonly conversation: ServerStore | null }) {
  const windowChat = useContext(WindowChatContext);
  const [page] = useState(createPageTalk);
  const pageTalk = useSyncExternalStore(page.subscribe, page.get, page.get);
  const send = windowChat?.host.onTalk ?? page.send;
  const talk = windowChat ? windowChat.talk : pageTalk;
  const form = talk?.form ?? "away";
  const theme = useChromeState().activeTheme;
  const language = useConsoleLocale() === "ko" ? "ko" : "en";
  useConsoleChatBindings(server, send, form, visible, page.send);

  // 퀵 입력은 다른 포털에 다시 마운트된다. 그 바깥에서 채팅을 떠날 때의 상대와
  // 퀵 입력이 열린 뒤 새로 고른 상대를 구분한다.
  const target = destination.surface ?? destination.objectiveId;
  const previous = useRef({ form, target });
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { form, target };
    if (form === "chat") return;
    if (!windowChat && before.form === "chat" && visible) selectAdmiral();
    else if (form === "quick" && before.form === "quick" && target && target !== before.target) {
      if (!windowChat) send({ type: "chat", mode: "chat" });
      else {
        // 바탕화면에서는 콘솔 대신 두 칸이 받는다. 사람은 두 칸 모두 그 사람으로, 단체방은 왼쪽 칸, 목표는 오른쪽 칸의 상세로 간다.
        const { surface, objectiveId } = destination;
        const speaking = windowChat.commodoreId;
        const quickOwner = { connectionId: speaking ? serverOfCommodore(speaking)?.id ?? null : server.id, ...(speaking ? { commodoreId: speaking } : {}) };
        const { commodoreId, taskforceId } = surface?.params ?? {};
        if (objectiveId) requestDesktopSide(windowChat.host, { owner: quickOwner, detail: objectiveId });
        else if (typeof taskforceId === "string") requestDesktopSide(windowChat.host, { owner: quickOwner, left: { kind: "room", id: taskforceId } });
        else if (typeof commodoreId === "string") {
          requestDesktopSide(windowChat.host, { owner: { connectionId: surface?.server?.id ?? serverOfCommodore(commodoreId)?.id ?? server.id, commodoreId }, left: { kind: "talk" } });
        }
      }
    }
  }, [destination, form, send, server, target, visible, windowChat]);

  useLayoutEffect(() => {
    if (!windowChat && form === "away") send({ type: "chat", mode: "chat" });
  }, [form, send, windowChat]);

  // 바탕화면의 사령관은 콘솔이 보이는 그 사령관의 답을 다시 띄우지 않는다.
  const companion = useOptionalScreenSlots()?.shell.companion;
  const flowOpen = useCommandBoardOpen();
  const viewed = visible && form === "chat" && !flowOpen && destination.surface?.surfaceId === COMMODORE_SURFACE_ID
    && typeof destination.surface.params.commodoreId === "string" ? destination.surface.params.commodoreId : null;
  const reportedId = destination.surface?.server?.id ?? server.id;
  useEffect(() => {
    companion?.reportViewedCommodore?.(viewed === null ? null : { connectionId: reportedId, commodoreId: viewed });
    return () => { if (viewed !== null) companion?.reportViewedCommodore?.(null); };
  }, [companion, viewed, reportedId]);

  if (pageTalk.form === "deck") return <PageDeck server={server} send={page.send} theme={theme} language={language} />;
  if (!talk || form === "away") return null;
  if (form === "quick" && windowChat?.commodoreId) {
    return (
      <CompanionCommodoreQuick
        key={windowChat.commodoreId}
        commodoreId={windowChat.commodoreId}
        root={windowChat.quickRoot}
        talk={talk}
        onTalk={send}
        onQuickHeight={windowChat.onQuickHeight}
        language={language}
        theme={theme}
        side={windowChat.quickSide}
        closing={windowChat.quickClosing}
      />
    );
  }
  const chat = (
    <ConversationPresenceSurface.Provider value={visible && windowChat ? "companion" : visible ? "flow" : null}>
      <CompanionAdmiralChat
        destination={destination}
        visible={visible || form === "quick"}
        server={server}
        conversation={conversation}
        language={language}
        theme={theme}
        talk={talk}
        onTalk={send}
        onQuickHeight={windowChat?.onQuickHeight}
        quickClosing={windowChat?.quickClosing}
        admiralSide={windowChat?.quickSide}
        flowRequest={windowChat?.flowRequest ?? null}
        flowNavigation={FLOW_NAVIGATION}
      />
    </ConversationPresenceSurface.Provider>
  );
  if (!windowChat) return <div className="companion-chat-shell" data-form={form}>{chat}</div>;
  return chat;
}

function worldDeckTone(): "light" | "dark" | null {
  const { theWorldOpen, theWorldSkyPhase } = document.documentElement.dataset;
  if (theWorldOpen !== "true") return null;
  return theWorldSkyPhase === "day" ? "light" : "dark";
}

function PageDeck({ server, send, theme, language }: {
  readonly server: ServerStore;
  readonly send: (event: AdmiralTalkEvent) => void;
  readonly theme: "light" | "dark";
  readonly language: "ko" | "en";
}) {
  const { width, height } = useConsoleAreaRect();
  const world = useProvidedFeatureRegistry()?.theWorld;
  const worldTone = useSyncExternalStore(subscribeRingTone, worldDeckTone);
  const inWorld = worldTone !== null;
  const deckRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!inWorld || !world) return;
    const star = deckRef.current?.querySelector<HTMLElement>(".admiral-deck-star");
    if (!star) return;
    // 갑판의 첫 그림이 준비된 장에서 두 캔버스를 맞바꾼다. 그 전에 접으면 월드는 그대로 둔다.
    star.style.opacity = "0";
    let taken = false;
    const cancel = waitPaintedThen(() => star, ({ painted }) => {
      if (!painted) return;
      world.setAdmiralHandoffHidden(true, server);
      taken = true;
      star.style.removeProperty("opacity");
    }, { settleFrames: 0 });
    return () => {
      cancel();
      star.style.removeProperty("opacity");
      if (taken) world.setAdmiralHandoffHidden(false, server);
    };
  }, [inWorld, server, world]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) send({ type: "close" });
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [send]);
  return (
    <PopupPortal mode="modal">
      <div ref={deckRef} className="companion-deck" data-world-overlay="">
        <AdmiralDeck
          open
          area={{ width, height }}
          anchor={null}
          language={language}
          tone={worldTone ?? theme}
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
