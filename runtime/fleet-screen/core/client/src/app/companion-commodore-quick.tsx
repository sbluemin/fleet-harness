import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { isAdmiralDelegationEntry, type CommodoreLiveEvent, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";

import { renderAdmiralOpenUIEntityAvatar } from "../../../../features/admiral/client/openui-ports.js";
import { admiralSummaryLine } from "../../../../features/admiral/client/admiral-summary-line.js";
import { actionFailureWord, commodoreCliFailure, commodoreConversationEntries, commodoreConversationLiveEntries } from "../../../../features/commodore/client/commodore-chat.js";
import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommodoreComposer, fillCommodoreComposerDraft } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { useCommodoreObjectiveIndex } from "../../../../features/commodore/client/commodore-reference-input.js";
import { useCommodoreDecisionDock } from "../../../../features/commodore/client/commodore-person-inbox.js";
import { commodoreMessageContent, loadCommodore, loadTranscript, messageCommodore, noteCommodoreLanguage, transcriptNeeded, useCommodore, useCommodoreName } from "../../../../features/commodore/client/commodore-state.js";
import { getT } from "../../../../features/commodore/client/i18n/index.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import { QuickAdmiralBubbleStack } from "../../../../features/companion/client/quick-admiral-bubbles.js";
import { QUICK_ADMIRAL_BUBBLE_MAX, type QuickAdmiralBubbleMessage } from "../../../../features/companion/client/quick-admiral-bubbles-model.js";
import { OpenUIEntityAvatarContext, OpenUINavigationContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import type { AgentConversationEntry } from "../../../../features/execution/shared/chat-renderer.js";
import { openCommanderConversation } from "../../../../features/objectives/client/commanders/commander-navigation.js";
import { serverOfCommodore, subscribeCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { MachineScope, useMachine } from "../runtime/machine-scope.js";
import { useQuickHeight } from "./companion-admiral.js";

/** 방금 보낸 말. 제독이 맡긴 일과 목표 화면에서 보낸 말은 이 입력창에서 보낸 말이 아니다. */
const isOwnMessage = (entry: CommodoreTranscriptEntry): boolean =>
  entry.kind === "message"
  && !isAdmiralDelegationEntry(entry)
  && !entry.threadObjectiveId;

type CommodoreReply = Extract<AgentConversationEntry, { kind: "message" }>;

const isReply = (item: AgentConversationEntry): item is CommodoreReply => item.kind === "message" && item.speaker.kind === "commodore";

/**
 * 콘솔 채팅이 그리는 대화(`confirmed`)에서 사령관의 말만 말풍선으로 옮긴다. 무엇을 보일지는 채팅이 정하고 여기서 더 거르지 않는다.
 * 글이 흘러나오는 동안에는 확정된 말을 다시 풀지 않는다.
 */
export function prepareQuickCommodoreMessages(
  entries: readonly CommodoreTranscriptEntry[],
  confirmed: readonly AgentConversationEntry[],
  keepId: string | null,
  { t, name, commodoreId }: { readonly t: ReturnType<typeof getT>; readonly name: string; readonly commodoreId: string },
): (live: readonly CommodoreLiveEvent[]) => readonly QuickAdmiralBubbleMessage[] {
  const texts = new Map<string, Extract<CommodoreTranscriptEntry, { kind: "text" }>>(entries.flatMap((entry) => entry.kind === "text" ? [[`c${entry.seq}`, entry] as const] : []));
  const counts = new Map<string, number>();
  // 흘러나오던 말이 확정돼도 같은 말풍선이 이어진다. 보고는 블록 번호로, 나머지는 턴 안의 차례로 잇는다.
  const idIn = (seen: Map<string, number>, turnId: string | undefined, blockId: string | undefined, fallback: string): string => {
    if (blockId) return `report:${blockId}`;
    if (!turnId) return fallback;
    const count = seen.get(turnId) ?? 0;
    seen.set(turnId, count + 1);
    return `turn:${turnId}:${count}`;
  };
  const settled = confirmed.filter(isReply).flatMap((item) => {
    const entry = texts.get(item.id);
    return entry && item.text.trim() ? [{ id: idIn(counts, entry.turnId, entry.report?.blockId, item.id), entry: item }] : [];
  });
  return (live) => {
    const turnId = live.findLast((event) => event.kind === "text-delta")?.turnId;
    const seen = new Map(counts);
    const flowing = commodoreConversationLiveEntries(t, entries, live, [], name, commodoreId).filter(isReply)
      .flatMap((item) => item.text.trim() ? [{ id: idIn(seen, turnId, item.report?.blockId, item.id), entry: item }] : []);
    const all = flowing.length ? [...settled, ...flowing] : settled;
    const recent = all.slice(-QUICK_ADMIRAL_BUBBLE_MAX);
    const kept = keepId ? all.slice(0, -QUICK_ADMIRAL_BUBBLE_MAX).find(({ id }) => id === keepId) : undefined;
    return kept ? [kept, ...recent] : recent;
  };
}

/** 바탕화면에 꺼낸 사령관의 퀵 입력. 제독의 퀵 입력과 같은 카드에 사령관 대화의 입력창을 세우고, 그 사령관이 사는 머신과 말한다. */
export function CompanionCommodoreQuick(props: CommodoreQuickProps) {
  const read = () => serverOfCommodore(props.commodoreId);
  return <MachineScope machine={useSyncExternalStore(subscribeCommodoreList, read, read)}><CommodoreQuick {...props} /></MachineScope>;
}

interface CommodoreQuickProps {
  readonly commodoreId: string;
  readonly root: HTMLElement | null;
  readonly talk: AdmiralTalk;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onQuickHeight: (height: number) => void;
  readonly language: "en" | "ko";
  readonly theme: "dark" | "light";
  readonly side: "left" | "right" | "center";
  readonly closing: boolean;
}

function CommodoreQuick({ commodoreId, root, talk, onTalk, onQuickHeight, language, theme, side, closing }: CommodoreQuickProps) {
  const t = getT(language);
  const server = useMachine();
  noteCommodoreLanguage(language);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  useQuickHeight(stage, onQuickHeight);
  const { view, entries, live } = useCommodore(commodoreId);
  const name = useCommodoreName(commodoreId, t);
  const [failure, setFailure] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  useEffect(() => {
    void loadCommodore(commodoreId);
    if (transcriptNeeded(commodoreId)) void loadTranscript(commodoreId);
  }, [commodoreId]);

  const fail = (error: unknown): void => setFailure(actionFailureWord(t, error));
  const clearFailure = (): void => setFailure(null);
  const { notice, selectionNonce, openComposer } = talk;
  const [ask, setAsk] = useState<{ readonly askId: string; readonly nonce: number } | null>(null);
  useEffect(() => {
    if (!notice) return;
    if (notice.kind === "ask") setAsk({ askId: notice.id.slice(notice.id.indexOf(":") + 1), nonce: selectionNonce });
    onTalk({ type: "shown" });
  }, [notice, onTalk, selectionNonce]);
  const decision = useCommodoreDecisionDock({ theaterId: commodoreId, language, compactOpen: true, requestedAsk: ask, onEnded: fail });

  // 창이 뜨는 동안 입력칸이 늦게 설 수 있다.
  const focused = useRef<{ readonly stage: HTMLDivElement; readonly nonce: number } | null>(null);
  const usable = view?.boardReady === true && view.enabled;
  useLayoutEffect(() => {
    if (!stage || !usable || !openComposer) return undefined;
    if (focused.current?.stage === stage && focused.current.nonce === selectionNonce) return undefined;
    const quickWin = stage.ownerDocument.defaultView ?? window;
    let frame = 0;
    let left = 30;
    const look = (): void => {
      const field = stage.querySelector<HTMLElement>('.objectives-commodore-foot :is([contenteditable="true"], textarea)');
      if (field && !field.closest("[inert], [hidden]")) {
        field.focus({ preventScroll: true });
        if (stage.ownerDocument.activeElement === field) {
          focused.current = { stage, nonce: selectionNonce };
          return;
        }
      }
      if ((left -= 1) > 0) frame = quickWin.requestAnimationFrame(look);
    };
    look();
    return () => quickWin.cancelAnimationFrame(frame);
  }, [openComposer, selectionNonce, stage, usable]);

  const index = useCommodoreObjectiveIndex(commodoreId);
  // 자문은 말풍선이 되지 않으므로 싣지 않는다.
  const confirmed = useMemo(
    () => commodoreConversationEntries(t, commodoreId, entries, [], index.live, undefined, index.finished, name, Number.POSITIVE_INFINITY, index.archived),
    [commodoreId, entries, index, name, t],
  );
  const selectMessages = useMemo(() => prepareQuickCommodoreMessages(entries, confirmed, expandedId, { t, name, commodoreId }), [commodoreId, confirmed, entries, expandedId, name, t]);
  const messages = useMemo(() => selectMessages(live), [live, selectMessages]);
  const send = async (...args: Parameters<typeof messageCommodore>) => {
    const receipt = await messageCommodore(...args);
    onTalk({ type: "sent" });
    return receipt;
  };
  const reply = {
    send: (text: string) => { void send(commodoreId, text).catch(fail); },
    draft: (text: string) => fillCommodoreComposerDraft(commodoreId, text),
  };
  const port = useCommodoreOpenUIPort(commodoreId, (id) => openCommanderConversation(commodoreId, id), openCommodoreConversation);
  const messageContent = useMemo(() => commodoreMessageContent(commodoreId, server), [commodoreId, server]);
  const said = talk.words?.phase === "sent" ? entries.findLast(isOwnMessage) : undefined;

  const content = (
    <div ref={setStage} className="conversation-stage companion-admiral-stage companion-commodore-quick" data-form="quick" data-commodore-id={commodoreId}>
      <div className="companion-chat-body">
        {messages.length > 0 ? (
          <OpenUINavigationContext.Provider value={port}>
            <OpenUIEntityAvatarContext.Provider value={renderAdmiralOpenUIEntityAvatar}>
              <QuickAdmiralBubbleStack
                messages={messages}
                messageContent={messageContent}
                onOpenReportObjective={(id, owner) => openCommanderConversation(owner ?? commodoreId, id)}
                speaker={name}
                language={language}
                tone={theme}
                side={side}
                closing={closing}
                expandedId={expandedId}
                onExpandedChange={setExpandedId}
                reply={reply}
              />
            </OpenUIEntityAvatarContext.Provider>
          </OpenUINavigationContext.Provider>
        ) : null}
        {said?.kind === "message" ? (
          <p className="companion-quick-words is-sent" data-testid="companion-quick-sent">
            {admiralSummaryLine(referencePlainText(said.text, said.references?.map(({ id, title }) => ({ id, label: title }))), language)}
          </p>
        ) : null}
        <footer className="objectives-commodore-foot">
          {failure ? <p className="objectives-commodore-failure" role="alert">{failure}</p> : null}
          <CommodoreComposer
            t={t}
            theaterId={commodoreId}
            decisionDock={decision}
            decisionShell
            active={usable}
            running={view?.run.phase === "turn"}
            placeholder={t("commodore.composer.recipient", { name })}
            ariaLabel={t("commodore.composer.firstLabel", { name })}
            onFail={fail}
            onClear={clearFailure}
            cliGate
            cliModel={view?.state.model}
            cliFailure={commodoreCliFailure(entries)}
            sender={({ text, attachmentIds, references, clientSendId }) => send(commodoreId, text, attachmentIds, references, clientSendId ? { clientSendId } : undefined)}
          />
        </footer>
      </div>
    </div>
  );
  return root ? createPortal(content, root) : null;
}
