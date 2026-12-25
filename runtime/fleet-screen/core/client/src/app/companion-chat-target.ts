import {
  ADMIRAL_TALK_AWAY,
  stepAdmiralTalk,
  type AdmiralTalk,
  type AdmiralTalkEvent,
  type AdmiralTalkNotice,
} from "@fleet-console/protocol/features/workspace/shared/admiral-talk";

import { leaveAdmiralPlanStage } from "../../../../features/admiral/client/admiral-state.js";

/** 지금 어느 서버의 제독과, 어떤 모습으로 말하고 있는가. */
export interface CompanionChatSelection extends AdmiralTalk {
  readonly connectionId: string | null;
}

/** 대화창이 무엇을 보일지 정하는 신호. 0이면 고르지 않은 것이다. */
export interface CompanionChatSignals {
  readonly askNonce: number;
  readonly planNonce: number;
  /** 바로 말을 걸려고 열 때마다 바뀐다. 0이면 소식이나 메뉴로 열었다. */
  readonly composerNonce: number;
  /** 알림이나 배지로 대화를 열 때마다 바뀐다. 입안 무대가 떠 있으면 대화로 돌아온다. */
  readonly leaveStageNonce: number;
  /** 아직 보여 주지 않은 소식. */
  readonly notice: AdmiralTalkNotice | null;
}

export function companionChatSignals(talk: AdmiralTalk): CompanionChatSignals {
  return {
    askNonce: talk.openAsk ? talk.selectionNonce : 0,
    planNonce: talk.openPlan ? talk.selectionNonce : 0,
    composerNonce: talk.openComposer ? talk.selectionNonce : 0,
    leaveStageNonce: talk.leaveStageNonce,
    notice: talk.notice,
  };
}

export interface AdmiralTalkStore<Extra extends object> {
  get(): CompanionChatSelection & Extra;
  subscribe(listener: () => void): () => void;
  /** 일어난 일을 알린다. 무엇이 바뀔지는 공용 규칙이 정한다. */
  send(event: AdmiralTalkEvent): void;
  /** 다른 곳에서 정해진 상태를 그대로 받는다. */
  follow(next: { readonly talk: AdmiralTalk; readonly connectionId: string | null }): void;
  update(patch: Partial<Extra & Pick<CompanionChatSelection, "connectionId">>): void;
}

/**
 * 제독과 말하는 자리 하나의 상태. 콘솔은 여기서 규칙을 돌리고, 바탕화면의 창은 `forward`로 일어난 일을
 * 창을 가진 쪽에 넘긴 뒤 정해진 상태를 `follow`로 받는다. 돌리는 규칙은 같은 `stepAdmiralTalk`이다.
 */
export function createAdmiralTalkStore<Extra extends object>(
  extra: Extra,
  forward?: (event: AdmiralTalkEvent) => void,
): AdmiralTalkStore<Extra> {
  let talk = ADMIRAL_TALK_AWAY;
  let rest: Extra & { readonly connectionId: string | null } = { connectionId: null, ...extra };
  let snapshot: CompanionChatSelection & Extra = { ...talk, ...rest };
  const listeners = new Set<() => void>();
  const emit = (): void => {
    snapshot = { ...talk, ...rest };
    for (const listener of [...listeners]) listener();
  };
  const settle = (next: AdmiralTalk): boolean => {
    if (next === talk) return false;
    // 새로 그린 화면이 무대를 한 번 더 띄우지 않도록 먼저 나온다.
    if (next.leaveStageNonce > talk.leaveStageNonce) leaveAdmiralPlanStage();
    talk = next;
    return true;
  };
  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    send(event) {
      if (forward) forward(event);
      else if (settle(stepAdmiralTalk(talk, event))) emit();
    },
    follow(next) {
      const moved = settle(next.talk);
      if (!moved && rest.connectionId === next.connectionId) return;
      rest = { ...rest, connectionId: next.connectionId };
      emit();
    },
    update(patch) {
      if ((Object.keys(patch) as (keyof typeof patch)[]).every((key) => rest[key] === patch[key])) return;
      rest = { ...rest, ...patch };
      emit();
    },
  };
}
