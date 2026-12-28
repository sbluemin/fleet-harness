import { OpenUIPluginBoundary } from "../openui-boundary.js";
import type { AgentConversationProps } from "../../../shared/chat-renderer.js";
import * as React from "react";

import { ChatReferenceContext } from "./chat-reference.js";
import { ConversationMessageContent, GroupConversation, type BoardActionRecordRequest, type ConversationLogSnapshot } from "./group/group-conversation.js";
import { ConversationCommodoreContext, ConversationSpeakerSection, useLocalizedSnapshot } from "./group/speaker-mark.js";

/**
 * 플러그인 소유 대화를 Objective 대화와 같은 화면으로 — SDK `ctx.chat.Conversation` 의 호스트 구현.
 *
 * 화면 문법(말풍선·발화자 표식·가운데 줄·진행 줄·입력 자리)은 그룹 대화(`GroupConversation`) 하나가 진다. 여기는 플러그인이 준
 * 줄을 스냅숏 모양으로 감싸 발화자 이름을 화면 언어로 고치고(그룹 대화와 같은 `useLocalizedSnapshot`), 사령관 표식이 쓸 정체성(사령관 UUID)을 알려 준다. 플러그인의 카드는 그룹 대화와 같은 본문 끝 자리에 선다.
 */
export function AgentConversation({ inheritAccent, presence, entries, participants, speakerMarks, speakerNames, working, language, commodoreId, speakerSection = null, commodoreActivity = null, loading = false, empty, accessibleNames, older = null, reveal = null, onOpenReportObjective, openBoardAction = null, commodoreExchanges = false, cards, overlay = null, decision = null, decisionInComposer = false, messageContent, composer, inlineWorking = false, workingCapsule, composerTopEntries = false, composerLead = null, references, onOpenUISend, onOpenUIDraft, openUIOpen }: AgentConversationProps) {
  const snapshot = useLocalizedSnapshot(React.useMemo<ConversationLogSnapshot>(() => ({
    rootObjectiveId: null,
    entries,
    participants,
    working,
    decision: null,
    holds: [],
    preview: null,
    loading,
    truncated: false,
    unavailableObjectiveIds: [],
  }), [entries, participants, working, loading]), language);
  const entriesRef = React.useRef(entries);
  entriesRef.current = entries;
  // 누를 때만 줄을 찾는다. 줄이 늘 때마다 새 함수를 주면 말풍선이 모두 다시 그려진다.
  const openRecord = React.useMemo(() => {
    if (!openBoardAction) return undefined;
    return (request: BoardActionRecordRequest) => {
      const entry = entriesRef.current.find((candidate) => candidate.id === request.entryId);
      if (entry?.kind === "board-action") openBoardAction.open(entry);
    };
  }, [openBoardAction]);
  // 답 단추 — 플러그인 대화의 받는 이는 그 입력창 하나라 화자는 묻지 않는다.
  const reply = React.useMemo(() => (onOpenUISend ? (text: string) => onOpenUISend(text) : undefined), [onOpenUISend]);
  const draft = React.useMemo(() => (onOpenUIDraft ? (text: string) => onOpenUIDraft(text) : undefined), [onOpenUIDraft]);
  const conversation = (
    <GroupConversation
      inheritAccent={inheritAccent}
      presence={presence}
      snapshot={snapshot}
      language={language}
      onOpenReportObjective={onOpenReportObjective}
      {...(openRecord ? { onOpenCommodoreRecord: openRecord, boardActionLabel: openBoardAction!.label } : {})}
      {...(empty !== undefined ? { empty } : {})}
      {...(accessibleNames ? { accessibleNames } : {})}
      older={older}
      reveal={reveal}
      cards={cards}
      overlay={overlay}
      decision={decision}
      decisionInComposer={decisionInComposer}
      composer={composer}
      inlineWorking={inlineWorking}
      workingCapsule={workingCapsule}
      composerTopEntries={composerTopEntries}
      composerLead={composerLead}
      {...(speakerMarks !== undefined ? { speakerMarks } : {})}
      {...(speakerNames !== undefined ? { speakerNames } : {})}
      {...(commodoreExchanges ? { commodoreExchanges } : {})}
      {...(reply ? { onOpenUISend: reply } : {})}
      {...(draft ? { onOpenUIDraft: draft } : {})}
      commodoreActivity={commodoreActivity}
    />
  );
  return (
    <OpenUIPluginBoundary port={openUIOpen} language={language}><ConversationCommodoreContext.Provider value={commodoreId ?? null}>
      <ChatReferenceContext.Provider value={references ?? null}>
        <ConversationMessageContent.Provider value={messageContent}>
          <ConversationSpeakerSection.Provider value={speakerSection}>
            {conversation}
          </ConversationSpeakerSection.Provider>
        </ConversationMessageContent.Provider>
      </ChatReferenceContext.Provider>
    </ConversationCommodoreContext.Provider></OpenUIPluginBoundary>
  );
}
