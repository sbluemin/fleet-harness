import { useCallback, useMemo } from "react";
import type { AdmiralStateView, AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AgentConversationProps } from "../../execution/shared/chat-renderer.js";
import type { ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { ConversationMessage } from "../../execution/client/agent/chat/group/message-content.js";
import { continuesAnswer, type AdmiralAnswerFlow } from "./admiral-answers.js";
import { AdmiralAnswerFixes, AdmiralAnswerQuotes, AdmiralAskLines, AdmiralRetryButton, type useEarlierReplies } from "./admiral-ask-lines.js";
import { AdmiralOperationLine, AdmiralReportLines, liveAdmiralReport, type AdmiralLineLookup } from "./admiral-lines.js";
import { AdmiralReportReplyButton } from "./admiral-report-reply.js";
import { getAdmiralEntryReceivedAt, type AdmiralLiveStream } from "./admiral-state.js";
import { getAdmiralT, type AdmiralLanguage } from "./i18n.js";

const LIVE_TEXT_ID = "admiral:live:text";

export const admiralSpeakerOf = (name: string): ConversationSpeaker => ({ kind: "commodore", name, commodoreId: "admiral" });

/** 제독의 말 한 건. 콘솔의 제독 대화와 제독 퀵 입력이 함께 쓴다. */
export function admiralMessage(entry: Extract<AdmiralTranscriptEntry, { readonly kind: "text" }>, speaker: ConversationSpeaker, text = entry.text): ConversationMessage {
  return { kind: "message", id: `a${entry.seq}`, at: entry.at, objectiveId: "", speaker, text, format: "markdown", streaming: false };
}

/** 쓰는 중인 제독의 말. 아직 보일 때가 아니면 null이다. */
export function liveAdmiralMessage(transcript: readonly AdmiralTranscriptEntry[], live: AdmiralLiveStream, speaker: ConversationSpeaker): ConversationMessage | null {
  if (!live.text || live.planId) return null;
  // 새로 읽은 원장에 이미 도착한 보고와 같은 턴의 실시간 글이 겹칠 수 있다.
  if (live.reportDelegationIds?.length && live.turnId
    && transcript.some((row) => row.kind === "text" && row.reportDelegationIds?.length && row.turnId === live.turnId)) return null;
  // 앞 답의 자리를 이어받을 답은 다 쓴 뒤에 한 번에 바꾼다. 쓰는 동안에는 앞 답을 읽을 수 있다.
  if (live.answer?.replaces !== undefined && continuesAnswer(transcript, live.answer.replaces)) return null;
  return { kind: "message", id: LIVE_TEXT_ID, at: null, objectiveId: "", speaker, text: live.text, format: "markdown", streaming: true };
}

/** 제독의 말에 붙는 보고 줄, 작전 줄, 바로잡은 말과 단추. 콘솔의 제독 대화와 제독 퀵 입력이 함께 쓴다. */
export function useAdmiralMessageContent({ transcript, live, state, lines, flow, earlier, goTo, openOperation, language }: {
  readonly transcript: readonly AdmiralTranscriptEntry[];
  readonly live: AdmiralLiveStream;
  readonly state: AdmiralStateView | null | undefined;
  readonly lines: AdmiralLineLookup;
  readonly flow: AdmiralAnswerFlow;
  /** 합친 답이 온 첫 답을 접고 펴는 대화에서만 준다. */
  readonly earlier?: ReturnType<typeof useEarlierReplies>;
  readonly goTo: (seq: number) => void;
  readonly openOperation: (taskId: string) => void;
  readonly language: AdmiralLanguage;
}): NonNullable<AgentConversationProps["messageContent"]> {
  const { delegations, taskforces } = state ?? {};
  const delegationsById = useMemo(() => new Map((delegations ?? []).map((item) => [item.id, item] as const)), [delegations]);
  const membersOf = useCallback((id: string) => taskforces?.find((item) => item.taskforceId === id)?.members.map((member) => member.commodoreId) ?? [], [taskforces]);
  return useMemo(() => {
    const byId = new Map(transcript.map((entry) => [`a${entry.seq}`, entry]));
    const titleFor = (id: string, seq: number) => {
      const task = lines.taskOf(id);
      return task ? `${task.emoji} ${task.title}` : delegationsById.get(id)?.commodoreAlias
        || `${getAdmiralT(language)("admiral.conversation.reportBadge")} #${seq}`;
    };
    return ({ id }) => {
      const entry = byId.get(id);
      if (entry?.kind === "message" && entry.reportRef) {
        const { seq, delegationId } = entry.reportRef;
        return { header: <div className="admiral-report-quoted">↳ {titleFor(delegationId, seq)}</div> };
      }
      const answer = id === LIVE_TEXT_ID ? live.answer : entry?.kind === "text" ? entry.answer : undefined;
      const seq = entry?.seq ?? -1;
      const asks = flow.lines.get(seq);
      const lead = flow.leadOf.get(seq);
      if (answer || asks || lead !== undefined) {
        const replaced = lead === undefined ? undefined : earlier?.folded.has(seq) ? "folded" as const : earlier?.opened.has(seq) ? "quiet" as const : undefined;
        const group = lead === undefined ? [] : [...flow.leadOf].flatMap(([member, at]) => at === lead ? [member] : []);
        // 받은 답이 하나도 없고 물은 곳도 하나면 말풍선 안의 단추로 충분하다.
        const failed = asks?.filter((line) => line.state === "failed") ?? [];
        const inBubble = flow.unanswered.has(seq) && lead === undefined && asks?.length === 1 && failed.length === 1;
        return {
          ...(answer ? { header: <AdmiralAnswerQuotes asked={answer.asked} onOpen={goTo} /> } : {}),
          ...(answer?.fixes?.length ? { lead: <AdmiralAnswerFixes fixes={answer.fixes} language={language} /> } : {}),
          ...(inBubble ? { footer: <AdmiralRetryButton questionId={failed[0]!.questionId} language={language} /> } : {}),
          ...(asks && !inBubble ? { after: (
            <AdmiralAskLines
              lines={asks}
              earlier={replaced ? { open: replaced === "quiet", toggle: () => earlier?.toggle(group) } : undefined}
              retry={answer !== undefined && lead === undefined}
              onOpen={goTo}
              language={language}
            />
          ) } : {}),
          replaced,
        };
      }
      const report = id === LIVE_TEXT_ID ? live.reportDelegationIds && liveAdmiralReport(live.reportDelegationIds, lines) : entry?.kind === "text" ? entry.report : undefined;
      const header = report?.rows.length ? (
        <AdmiralReportLines report={report} lines={lines} membersOf={membersOf} language={language} receivedAt={report.plain && getAdmiralEntryReceivedAt(id) || undefined} />
      ) : null;
      if (id === LIVE_TEXT_ID) return header ? { header } : undefined;
      if (entry?.kind === "text" && entry.launch) {
        const { launch } = entry;
        const now = lines.taskOf(launch.taskId);
        return {
          header: (
            <div className="admiral-lines">
              <AdmiralOperationLine title={now?.title ?? launch.title} emoji={now?.emoji ?? launch.emoji} state={lines.operation(launch.taskId)} language={language} receivedAt={getAdmiralEntryReceivedAt(id)} onOpen={() => openOperation(launch.taskId)} />
            </div>
          ),
          body: <p className="admiral-line-body">{launch.text}</p>,
        };
      }
      if (entry?.kind !== "text" || entry.planId || !entry.reportDelegationIds?.length) return undefined;
      const targets = new Map<string, string>();
      for (const key of entry.reportDelegationIds) {
        const taskId = delegationsById.get(key)?.taskId ?? key;
        if (!targets.has(taskId)) targets.set(taskId, key);
      }
      return { ...(header ? { header } : {}), ...(header && report?.plain ? { body: <></> } : {}), footer: (
        <div className="admiral-report-targets">
          {[...targets.values()].map((delegationId) => (
            <AdmiralReportReplyButton
              key={delegationId}
              seq={entry.seq}
              delegationId={delegationId}
              title={titleFor(delegationId, entry.seq)}
              showTitle={targets.size > 1}
              language={language}
            />
          ))}
        </div>
      ) };
    };
  }, [transcript, lines, membersOf, openOperation, delegationsById, language, flow, earlier, goTo, live.answer, live.reportDelegationIds]);
}
