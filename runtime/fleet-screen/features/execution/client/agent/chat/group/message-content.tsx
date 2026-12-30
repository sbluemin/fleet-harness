import type { ConsoleLocale } from "@fleet-console/i18n";
import { LiveSweep } from "@fleet-console/ui/live-sweep";
import type { AgentConversationProps } from "../../../../shared/chat-renderer.js";
import type { ConversationMessageReport, GroupTimelineEntry } from "../../../../shared/conversation/types.js";
import { CommodoreMessageLinks } from "../../markdown-link-boundary.js";
import { StreamedMarkdown } from "../../streamed-markdown.js";
import { ChatDispatchAttachments, ReadMedia } from "../chat-dispatch-attachments.js";
import { ChatReportGoalLine } from "./chat-goal-line.js";
import { ChatInlineHeaderRow } from "./chat-inline-header.js";
import { getGroupT } from "./group-chat-i18n.js";
import "@fleet-console/markdown/styles.css";
import "../chat.css";
import "./group-chat.css";

export type ConversationMessage = Extract<GroupTimelineEntry, { kind: "message" }>;
/** 대화의 주인이 말 하나에 덧붙이는 것 — 제독의 보고 줄, 바로잡은 말, 사령관의 파일 링크처럼 대화마다 다르다. */
export type ConversationMessageParts = ReturnType<NonNullable<AgentConversationProps["messageContent"]>>;

/** 첫 문단이 끝나는 자리. 글이 펜스로 시작하면 가르지 않고 맨 끝에 붙인다. */
function firstBlockEnd(text: string): number {
  const end = /^\s*(?:```|~~~)/u.test(text) ? -1 : text.search(/\n[ \t]*\n/u);
  return end < 0 ? text.length : end;
}

/**
 * 말풍선 안의 내용 — 목표 줄, 덧붙인 줄, 첨부, 글, 읽은 그림, 꼬리.
 * 콘솔 대화의 말풍선과 데스크톱 퀵 입력의 말풍선이 함께 쓴다. 겉모양과 접기, 크기는 부르는 쪽이 정한다.
 * 감싸는 상자에는 `group-chat-bubble-body`를 달아 표와 카드의 폭 규칙을 함께 받는다.
 */
export function ConversationMessageContents({ entry, parts, language, onOpenReportObjective, onOpenUISend, onOpenUIDraft }: {
  readonly entry: ConversationMessage;
  readonly parts: ConversationMessageParts;
  readonly language: ConsoleLocale | undefined;
  readonly onOpenReportObjective?: AgentConversationProps["onOpenReportObjective"];
  readonly onOpenUISend?: ((text: string) => void) | undefined;
  readonly onOpenUIDraft?: ((text: string) => void) | undefined;
}) {
  const { text, speaker } = entry;
  // 생성형 UI(OpenUI 펜스)는 사령관·지휘관의 말에서만 그린다 — 구성원의 말은 지금처럼 코드 블록이다.
  const openui = speaker.kind === "commodore" || speaker.kind === "commander";
  // 지휘관·구성원의 응답은 채팅과 같이 마크다운이다. 흐르는 동안에는 글자 단위로 자란다.
  const prose = (part: string) => <StreamedMarkdown text={part} streaming={entry.streaming} preserveStreamingDom className="agent-chat-answer-body markdown-body group-chat-md" language={language} siteLinks openui={openui} {...(openui && onOpenUISend ? { onOpenUISend } : {})} {...(openui && onOpenUIDraft ? { onOpenUIDraft } : {})} />;
  const split = parts?.lead && !entry.streaming ? firstBlockEnd(text) : -1;
  const markdown = parts?.body ?? (text.trim().length === 0
    ? entry.streaming ? <span className="group-chat-writing agent-chat-live-text">{getGroupT(language)("group.streaming")}<LiveSweep /></span> : null
    : split < 0 ? prose(text) : <>{prose(text.slice(0, split))}{parts!.lead}{text.slice(split).trim() ? prose(text.slice(split)) : null}</>);
  const report = speaker.kind === "commodore" && !entry.via && entry.report && entry.report.objectives.length > 0 ? entry.report : null;
  return (
    <>
      {report ? <CommodoreReportGoals entryId={entry.id} report={report} owner={speaker.commodoreId} open={onOpenReportObjective} language={language} /> : null}
      {parts?.header}
      {/* 첨부는 사람 말풍선과 같은 자리(본문 앞)에 선다 — 문면 없이 첨부만 실은 말도 빈 말풍선이 아니다. */}
      {entry.attachments?.length ? <ChatDispatchAttachments attachments={entry.attachments} language={language ?? "en"} /> : null}
      {parts?.fileTarget ? <CommodoreMessageLinks target={parts.fileTarget} language={language}>{markdown}</CommodoreMessageLinks> : markdown}
      {entry.readMedia?.length ? <ReadMedia entry={entry} language={language ?? "en"} /> : null}
      {parts?.footer}
    </>
  );
}

/**
 * 사령관 응답 첫 줄의 명시적 보고 목표 표시 — 마운트 시 최종 이름 자리를 먼저 확보해 펼침 중 본문이 밀리지 않게 한다.
 * 같은 보고 안에서도 뒤늦게 붙은 목표만 등장하도록 목표별로 마운트 시각을 고정한다.
 */
function CommodoreReportGoals({ entryId, report, owner, open, language }: {
  readonly entryId: string;
  readonly report: ConversationMessageReport;
  readonly owner: string | undefined;
  readonly open: AgentConversationProps["onOpenReportObjective"];
  readonly language: ConsoleLocale | undefined;
}) {
  return (
    <ChatInlineHeaderRow className="group-chat-goal-row">
      {report.objectives.map((objective, index) => {
        const receivedAt = objective.receivedAt ?? report.receivedAt;
        return (
          <ChatReportGoalLine
            key={`${report.blockId}:${objective.id}:${receivedAt ?? ""}`}
            id={objective.id}
            title={objective.title}
            state={objective.state}
            language={language}
            index={index}
            receivedAt={receivedAt}
            onOpen={open ? () => open(objective.id, owner, entryId) : undefined}
          />
        );
      })}
    </ChatInlineHeaderRow>
  );
}
