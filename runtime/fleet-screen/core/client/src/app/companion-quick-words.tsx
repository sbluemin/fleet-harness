import { useMemo } from "react";
import { BriefMarkdown } from "@fleet-console/markdown/brief";
import { delegationHeadline } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { AdmiralTalkWords } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import { useAdmiralLines } from "../../../../features/admiral/client/admiral-lines.js";
import { useAdmiralSettled, useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { admiralReplyBody, admiralSummaryLine } from "../../../../features/admiral/client/admiral-summary-line.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";
import { QuickAdmiralBubbleStack } from "../../../../features/companion/client/quick-admiral-bubbles.js";
import {
  QUICK_ADMIRAL_BUBBLE_MAX,
  selectQuickAdmiralMessages,
} from "../../../../features/companion/client/quick-admiral-bubbles-model.js";
import { useConsoleState } from "../hooks/use-store.js";

/** 퀵 입력 카드 위에 최근 제독 말풍선을 띄운다. */
export function CompanionQuickBubbles({
  reportId,
  language,
  theme,
  side = "left",
  closing = false,
  onChat,
}: {
  readonly reportId: string | null;
  readonly language: AdmiralLanguage;
  /** 컴패니언 별도 창처럼 창 테마가 따로 주어지면 서버 설정보다 창 테마를 따른다. */
  readonly theme?: "dark" | "light" | undefined;
  readonly side?: "left" | "right" | "center";
  readonly closing?: boolean;
  readonly onChat: () => void;
}) {
  const { state, transcript, live } = useAdmiralSnapshot();
  const lines = useAdmiralLines(state);
  const consoleTheme = useConsoleState().activeTheme;
  const tone: "dark" | "light" = (theme ?? consoleTheme) === "light" ? "light" : "dark";
  const selection = useMemo(
    () => selectQuickAdmiralMessages(transcript, live, {
      maxCount: QUICK_ADMIRAL_BUBBLE_MAX,
      excludeReportId: reportId,
      lines,
    }),
    [lines, live, reportId, transcript],
  );
  if (selection.items.length === 0) return null;
  return (
    <QuickAdmiralBubbleStack
      messages={selection.items}
      language={language}
      tone={tone}
      side={side}
      closing={closing}
      onChat={onChat}
    />
  );
}

/** 퀵 입력에 이어 보일 말. 카드로 온 답은 채팅에서 본다. */
function QuickText({ title, text, language, onChat }: {
  readonly title?: string;
  readonly text: string;
  readonly language: AdmiralLanguage;
  readonly onChat: () => void;
}) {
  const plain = admiralReplyBody(text);
  return (
    <div className="companion-quick-words" tabIndex={0} data-testid="companion-quick-words">
      {title ? <p className="companion-quick-words-title">{title}</p> : null}
      {plain ? <BriefMarkdown text={plain} /> : null}
      {plain !== text.trim() ? (
        <button type="button" onClick={onChat}>{getAdmiralT(language)("admiral.quick.seeInChat")}</button>
      ) : null}
    </div>
  );
}

/** 입력창 카드 안에 남는 말. 고른 보고와 방금 보낸 말(답 대기 중)만 카드 안에 두고, 제독의 답은 위 말풍선에서 보인다. */
export function CompanionQuickWords({ words, reportId, language, onChat }: {
  readonly words: AdmiralTalkWords | null;
  readonly reportId: string | null;
  readonly language: AdmiralLanguage;
  readonly onChat: () => void;
}) {
  const { state, transcript } = useAdmiralSettled();
  const report = reportId === null ? undefined : state?.delegations.find((item) => item.id === reportId);
  if (report) {
    const title = admiralSummaryLine(report.objectiveTitle ?? delegationHeadline(report.request, report.fields), language) || report.commodoreAlias;
    const text = (report.status === "failed" ? report.attentionReason : undefined) || report.latestReply || report.summary || "";
    return <QuickText title={title} text={text} language={language} onChat={onChat} />;
  }
  if (words?.phase === "sent") {
    const said = transcript.findLast((entry) => entry.kind === "message");
    return said?.kind === "message" ? <p className="companion-quick-words is-sent" data-testid="companion-quick-sent">{admiralSummaryLine(referencePlainText(said.text, said.references?.map(({ id, title }) => ({ id, label: title }))), language)}</p> : null;
  }
  return null;
}
