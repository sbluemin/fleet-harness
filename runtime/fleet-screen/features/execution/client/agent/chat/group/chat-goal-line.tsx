import type { ConsoleLocale } from "@fleet-console/i18n";
import { isActiveReportObjectiveState } from "@fleet-console/protocol/features/commodore/shared/report-objectives";
import type { ConversationReportObjectiveState } from "../../../../shared/conversation/types.js";
import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { ObjectiveIcon } from "../../../../../objectives/client/swarm-glyph.js";
import { useAvatarToneOf } from "../../../../../commodore/client/avatars/avatar-accent.js";
import { getGroupT } from "./group-chat-i18n.js";
import { ChatInlineHeaderItem, type ChatInlineHeaderStateTone, type ChatInlineMark } from "./chat-inline-header.js";

/** 대화 속 목표 한 줄 — 사령관·태스크포스의 답과 제독의 보고가 함께 쓴다. `state`는 답을 쓴 턴에서 그 목표에 한 일이다. */
export function ChatGoalLine({ id, title, state, mark, stateLabel, pastLabel, stateTone, index, receivedAt, onOpen }: {
  readonly id: string;
  readonly title: string;
  readonly state?: ConversationReportObjectiveState | undefined;
  readonly mark?: ChatInlineMark | undefined;
  readonly stateLabel?: string | undefined;
  readonly pastLabel?: string | undefined;
  readonly stateTone?: ChatInlineHeaderStateTone | undefined;
  readonly index?: number | undefined;
  readonly receivedAt?: number | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  const toneOf = useAvatarToneOf();
  const shown = state ?? mark;
  return (
    <ChatInlineHeaderItem
      className="group-chat-goal-item"
      labelClassName="group-chat-goal-label"
      labelDataAttributes={{ "data-objective-title": id }}
      stateClassName={shown ? `group-chat-goal-state is-state-${shown}` : "group-chat-goal-state"}
      dataAttributes={shown ? { "data-goal-state": shown } : undefined}
      glyph={<ObjectiveIcon referenceId={id} className="chat-inline-header-glyph group-chat-goal-glyph" />}
      glyphLabelled
      label={title}
      stateLabel={stateLabel}
      mark={mark}
      pastLabel={pastLabel}
      stateTone={stateTone}
      tone={toneOf(objectiveRecordAvatarKey(id))}
      index={index}
      receivedAt={receivedAt}
      onClick={onOpen}
    />
  );
}

/** 목표를 어떤 상태로 바꾼 일. 나머지는 상태가 아니라 한 일이라 가운뎃점을 둔다. */
const GOAL_ACTION_MARK: Readonly<Partial<Record<ConversationReportObjectiveState, ChatInlineMark>>> = {
  stop: "stopped", complete: "done", archive: "archived",
};

/** 사령관의 답 위에 서는 목표 한 줄. 채팅과 퀵 입력이 함께 쓴다. */
export function ChatReportGoalLine({ id, title, state, language, index, receivedAt, onOpen }: {
  readonly id: string;
  readonly title: string;
  readonly state: ConversationReportObjectiveState | undefined;
  readonly language: ConsoleLocale | undefined;
  readonly index?: number | undefined;
  readonly receivedAt?: number | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  return (
    <ChatGoalLine
      id={id}
      title={title}
      state={state}
      mark={isActiveReportObjectiveState(state) ? "running" : state ? GOAL_ACTION_MARK[state] : undefined}
      stateLabel={state ? getGroupT(language)(`group.goal.state.${state}`) : undefined}
      index={index}
      receivedAt={receivedAt}
      onOpen={onOpen}
    />
  );
}
