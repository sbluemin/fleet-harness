import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { isAdmiralDelegationEntry, type CommodoreLiveEvent, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { stripCommodoreReportMarkers } from "@fleet-console/protocol/features/commodore/shared/report-markers";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";

import { renderAdmiralOpenUIEntityAvatar } from "../../../../features/admiral/client/openui-ports.js";
import { admiralReplyText, admiralSummaryLine } from "../../../../features/admiral/client/admiral-summary-line.js";
import { actionFailureWord, commodoreCliFailure } from "../../../../features/commodore/client/commodore-chat.js";
import { openCommodoreConversation } from "../../../../features/commodore/client/commodore-conversation-nav.js";
import { CommodoreComposer, fillCommodoreComposerDraft } from "../../../../features/commodore/client/commodore-inbox-section.js";
import { useCommodoreDecisionDock } from "../../../../features/commodore/client/commodore-person-inbox.js";
import { loadCommodore, loadTranscript, messageCommodore, noteCommodoreLanguage, transcriptNeeded, useCommodore, useCommodoreName } from "../../../../features/commodore/client/commodore-state.js";
import { getT } from "../../../../features/commodore/client/i18n/index.js";
import { useCommodoreOpenUIPort } from "../../../../features/commodore/client/openui-ports.js";
import { QuickAdmiralBubbleStack } from "../../../../features/companion/client/quick-admiral-bubbles.js";
import { QUICK_ADMIRAL_BUBBLE_MAX, type QuickAdmiralBubbleMessage } from "../../../../features/companion/client/quick-admiral-bubbles-model.js";
import { OpenUIEntityAvatarContext, OpenUINavigationContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { openCommanderConversation } from "../../../../features/objectives/client/commanders/commander-navigation.js";
import { useQuickHeight } from "./companion-admiral.js";

/** 사람과 나눈 말만 본다. 제독이 맡긴 일, 단체방, 목표에 딸린 말은 저마다 보이는 곳이 있다. */
const isOwnTalk = (entry: CommodoreTranscriptEntry | CommodoreLiveEvent): boolean =>
  !isAdmiralDelegationEntry(entry)
  && !("taskforceId" in entry && entry.taskforceId)
  && !("threadObjectiveId" in entry && entry.threadObjectiveId);

export function selectQuickCommodoreMessages(
  entries: readonly CommodoreTranscriptEntry[],
  live: readonly CommodoreLiveEvent[],
  keepId: string | null,
): readonly QuickAdmiralBubbleMessage[] {
  const counts = new Map<string, number>();
  const all: QuickAdmiralBubbleMessage[] = [];
  const add = (turnId: string | undefined, fallback: string, raw: string, streaming: boolean): void => {
    const source = stripCommodoreReportMarkers(raw);
    const { text, hasCard } = admiralReplyText(source);
    // 흘러나오던 말이 확정돼도 같은 말풍선이 이어진다.
    const count = turnId ? counts.get(turnId) ?? 0 : 0;
    if (turnId && !streaming) counts.set(turnId, count + 1);
    if (!text.trim() && !hasCard) return;
    all.push({ id: turnId ? `turn:${turnId}:${count}` : fallback, text, hasCard, source, ...(streaming ? { streaming: true } : {}) });
  };
  for (const entry of entries) if (entry.kind === "text" && isOwnTalk(entry)) add(entry.turnId, `seq:${entry.seq}`, entry.text, false);
  const flowing = live.filter((event) => event.kind === "text-delta" && isOwnTalk(event));
  const last = flowing.at(-1);
  if (last) add(last.turnId, "live", flowing.map((event) => event.kind === "text-delta" && event.turnId === last.turnId ? event.text : "").join(""), true);
  const recent = all.slice(-QUICK_ADMIRAL_BUBBLE_MAX);
  const kept = keepId ? all.slice(0, -QUICK_ADMIRAL_BUBBLE_MAX).find(({ id }) => id === keepId) : undefined;
  return kept ? [kept, ...recent] : recent;
}

/** 바탕화면에 꺼낸 사령관의 퀵 입력. 제독의 퀵 입력과 같은 카드에 사령관 대화의 입력창을 세운다. */
export function CompanionCommodoreQuick({ commodoreId, root, talk, onTalk, onQuickHeight, language, theme, side, closing }: {
  readonly commodoreId: string;
  readonly root: HTMLElement | null;
  readonly talk: AdmiralTalk;
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  readonly onQuickHeight: (height: number) => void;
  readonly language: "en" | "ko";
  readonly theme: "dark" | "light";
  readonly side: "left" | "right" | "center";
  readonly closing: boolean;
}) {
  const t = getT(language);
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
  const focused = useRef(0);
  const usable = view?.boardReady === true && view.enabled;
  useLayoutEffect(() => {
    if (!stage || !usable || !openComposer || focused.current === selectionNonce) return undefined;
    let frame = 0;
    let left = 30;
    const look = (): void => {
      const field = stage.querySelector<HTMLElement>('.objectives-commodore-foot :is([contenteditable="true"], textarea)');
      if (field) {
        focused.current = selectionNonce;
        field.focus({ preventScroll: true });
      } else if ((left -= 1) > 0) frame = requestAnimationFrame(look);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, [openComposer, selectionNonce, stage, usable]);

  const messages = useMemo(() => selectQuickCommodoreMessages(entries, live, expandedId), [entries, expandedId, live]);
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
  const said = talk.words?.phase === "sent" ? entries.findLast((entry) => entry.kind === "message" && isOwnTalk(entry)) : undefined;

  const content = (
    <div ref={setStage} className="conversation-stage companion-admiral-stage companion-commodore-quick" data-form="quick" data-commodore-id={commodoreId}>
      <div className="companion-chat-body">
        {messages.length > 0 ? (
          <OpenUINavigationContext.Provider value={port}>
            <OpenUIEntityAvatarContext.Provider value={renderAdmiralOpenUIEntityAvatar}>
              <QuickAdmiralBubbleStack
                messages={messages}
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
