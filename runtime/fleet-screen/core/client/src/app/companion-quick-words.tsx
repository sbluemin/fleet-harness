import { useCallback, useMemo, useState, type ReactNode } from "react";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import { delegationHeadline } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { AdmiralTalkWords } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";

import { readAnswerFlow } from "../../../../features/admiral/client/admiral-answers.js";
import { useAdmiralLines, useOpenOperation } from "../../../../features/admiral/client/admiral-lines.js";
import { useAdmiralMessageContent } from "../../../../features/admiral/client/admiral-message-content.js";
import { useAdmiralNavigation } from "../../../../features/admiral/client/admiral-nav-context.js";
import { fillAdmiralComposerDraft, focusAdmiralReport, openAdmiralConversation, sendAdmiralMessage, useAdmiralSettled, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { admiralReplyBody, admiralSummaryLine } from "../../../../features/admiral/client/admiral-summary-line.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { renderAdmiralOpenUIEntityAvatar, useAdmiralOpenUIPort } from "../../../../features/admiral/client/openui-ports.js";
import { OpenUIEntityAvatarContext, OpenUINavigationContext } from "../../../../features/execution/client/agent/openui-boundary.js";
import { StreamedMarkdown } from "../../../../features/execution/client/agent/streamed-markdown.js";
import { QuickAdmiralBubbleStack, type QuickBubbleReply } from "../../../../features/companion/client/quick-admiral-bubbles.js";
import {
  QUICK_ADMIRAL_BUBBLE_MAX,
  prepareQuickAdmiralMessages,
} from "../../../../features/companion/client/quick-admiral-bubbles-model.js";
import { useConsoleState } from "../hooks/use-store.js";

/** 카드 속 사령관과 목표는 채팅과 같이 이름을 풀고, 누르면 채팅이 그 상대로 펼쳐진다. */
function QuickCards({ language, children }: { readonly language: AdmiralLanguage; readonly children: ReactNode }) {
  const port = useAdmiralOpenUIPort(language, useAdmiralNavigation());
  return (
    <OpenUINavigationContext.Provider value={port}>
      <OpenUIEntityAvatarContext.Provider value={renderAdmiralOpenUIEntityAvatar}>{children}</OpenUIEntityAvatarContext.Provider>
    </OpenUINavigationContext.Provider>
  );
}

/** 말풍선에서 앞선 말로 간다. 퀵 입력에는 최근 말만 있어 채팅을 펼쳐 그 자리를 보인다. */
function goToMessage(seq: number): void {
  if (openAdmiralConversation({ openMode: "chat" })) focusAdmiralReport(seq);
}

/** 카드의 답 단추. 입력창에서 보낸 것과 같이 이어진다. */
function useQuickReply(language: AdmiralLanguage, onSent: () => void): QuickBubbleReply {
  const send = useCallback((text: string) => {
    void sendAdmiralMessage(text, language).then((sent) => { if (sent) onSent(); });
  }, [language, onSent]);
  return useMemo(() => ({ send, draft: fillAdmiralComposerDraft }), [send]);
}

/** 퀵 입력 카드 위에 최근 제독 말풍선을 띄운다. */
export function CompanionQuickBubbles({
  reportId,
  language,
  theme,
  side = "left",
  closing = false,
  onSent,
}: {
  readonly reportId: string | null;
  readonly language: AdmiralLanguage;
  /** 컴패니언 별도 창처럼 창 테마가 따로 주어지면 서버 설정보다 창 테마를 따른다. */
  readonly theme?: "dark" | "light" | undefined;
  readonly side?: "left" | "right" | "center";
  readonly closing?: boolean;
  readonly onSent: () => void;
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const reply = useQuickReply(language, onSent);
  const { state, transcript, live } = useAdmiralSnapshot();
  const lines = useAdmiralLines(state);
  const flow = useMemo(() => readAnswerFlow(transcript), [transcript]);
  const showOperation = useOpenOperation();
  const openOperation = useCallback((taskId: string) => {
    if (openAdmiralConversation({ openMode: "chat" })) showOperation(taskId);
  }, [showOperation]);
  const messageContent = useAdmiralMessageContent({ transcript, live, state, lines, flow, goTo: goToMessage, openOperation, language });
  const consoleTheme = useConsoleState().activeTheme;
  const tone: "dark" | "light" = (theme ?? consoleTheme) === "light" ? "light" : "dark";
  const selectMessages = useMemo(
    () => prepareQuickAdmiralMessages(transcript, {
      maxCount: QUICK_ADMIRAL_BUBBLE_MAX,
      excludeReportId: reportId,
      keepId: expandedId,
    }),
    [expandedId, reportId, transcript],
  );
  const selection = useMemo(() => selectMessages(live), [live, selectMessages]);
  if (selection.items.length === 0) return null;
  return (
    <QuickCards language={language}>
      <QuickAdmiralBubbleStack
        messages={selection.items}
        messageContent={messageContent}
        language={language}
        tone={tone}
        side={side}
        closing={closing}
        expandedId={expandedId}
        onExpandedChange={setExpandedId}
        reply={reply}
      />
    </QuickCards>
  );
}

/** 퀵 입력에 이어 보일 보고. 글은 처음부터 모두 보이고, 글에서 뺀 카드만 그 자리에서 펼친다. */
function QuickText({ title, text, language, onSent }: {
  readonly title?: string;
  readonly text: string;
  readonly language: AdmiralLanguage;
  readonly onSent: () => void;
}) {
  const [full, setFull] = useState(false);
  const reply = useQuickReply(language, onSent);
  const plain = admiralReplyBody(text);
  return (
    <div className="companion-quick-words" tabIndex={0} data-testid="companion-quick-words">
      {title ? <p className="companion-quick-words-title">{title}</p> : null}
      {full ? (
        <QuickCards language={language}>
          <StreamedMarkdown text={text} streaming={false} className="markdown-body companion-quick-words-full" language={language} siteLinks openui onOpenUISend={reply.send} onOpenUIDraft={reply.draft} />
        </QuickCards>
      ) : plain ? <BriefMarkdown text={plain} /> : null}
      {plain !== text.trim() ? (
        <button type="button" aria-expanded={full} onMouseDown={(event) => event.preventDefault()} onClick={() => setFull((value) => !value)}>
          {getAdmiralT(language)(full ? "admiral.quick.collapse" : "admiral.quick.expand")}
        </button>
      ) : null}
    </div>
  );
}

/** 입력창 카드 안에 남는 말. 고른 보고와 방금 보낸 말(답 대기 중)만 카드 안에 두고, 제독의 답은 위 말풍선에서 보인다. */
export function CompanionQuickWords({ words, reportId, language, onSent }: {
  readonly words: AdmiralTalkWords | null;
  readonly reportId: string | null;
  readonly language: AdmiralLanguage;
  readonly onSent: () => void;
}) {
  const { state, transcript } = useAdmiralSettled();
  const report = reportId === null ? undefined : state?.delegations.find((item) => item.id === reportId);
  if (report) {
    const title = admiralSummaryLine(report.objectiveTitle ?? delegationHeadline(report.request, report.fields), language) || report.commodoreAlias;
    const text = (report.status === "failed" ? report.attentionReason : undefined) || report.latestReply || report.summary || "";
    return <QuickText key={report.id} title={title} text={text} language={language} onSent={onSent} />;
  }
  if (words?.phase === "sent") {
    const said = transcript.findLast((entry) => entry.kind === "message");
    return said?.kind === "message" ? <p className="companion-quick-words is-sent" data-testid="companion-quick-sent">{admiralSummaryLine(referencePlainText(said.text, said.references?.map(({ id, title }) => ({ id, label: title }))), language)}</p> : null;
  }
  return null;
}
