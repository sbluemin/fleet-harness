import { BriefMarkdown } from "@fleet-console/markdown/brief";
import { delegationHeadline } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AdmiralTalkWords } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import { useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { admiralSummaryLine } from "../../../../features/admiral/client/admiral-summary-line.js";
import { getAdmiralT, type AdmiralLanguage } from "../../../../features/admiral/client/i18n.js";

const CARD = /```openui[\s\S]*?(?:```|$)/gu;

/** 퀵 입력에 이어 보일 말. 카드로 온 답은 채팅에서 본다. */
function QuickText({ title, text, language, onChat }: {
  readonly title?: string;
  readonly text: string;
  readonly language: AdmiralLanguage;
  readonly onChat: () => void;
}) {
  const plain = text.replace(CARD, "").trim();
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

/** 입력창 위에 이어 보이는 말. 고른 보고가 먼저고, 없으면 방금 주고받은 말이다. */
export function CompanionQuickWords({ words, reportId, language, onChat }: {
  readonly words: AdmiralTalkWords | null;
  readonly reportId: string | null;
  readonly language: AdmiralLanguage;
  readonly onChat: () => void;
}) {
  const { state, transcript } = useAdmiralSnapshot();
  const report = reportId === null ? undefined : state?.delegations.find((item) => item.id === reportId);
  if (report) {
    const title = admiralSummaryLine(report.objectiveTitle ?? delegationHeadline(report.request, report.fields), language) || report.commodoreAlias;
    const text = (report.status === "failed" ? report.attentionReason : undefined) || report.latestReply || report.summary || "";
    return <QuickText title={title} text={text} language={language} onChat={onChat} />;
  }
  if (words?.phase === "sent") {
    const said = transcript.findLast((entry) => entry.kind === "message");
    return said?.kind === "message" ? <p className="companion-quick-words is-sent" data-testid="companion-quick-sent">{admiralSummaryLine(said.text, language)}</p> : null;
  }
  if (words?.phase !== "reply") return null;
  const reply = transcript.findLast((entry) => entry.kind === "text" && !entry.reportDelegationIds?.length && !entry.planId && entry.text.trim() !== "");
  return reply?.kind === "text" ? <QuickText text={reply.text} language={language} onChat={onChat} /> : null;
}
