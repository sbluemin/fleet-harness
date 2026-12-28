import {
  ADMIRAL_TALK_AWAY,
  stepAdmiralTalk,
  type AdmiralTalk,
  type AdmiralTalkEvent,
  type AdmiralTalkNotice,
} from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { reuseEqual } from "../runtime/reuse-equal.js";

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
  /** 아직 보여 주지 않은 소식. */
  readonly notice: AdmiralTalkNotice | null;
}

export function companionChatSignals(talk: AdmiralTalk): CompanionChatSignals {
  return {
    askNonce: talk.openAsk ? talk.selectionNonce : 0,
    planNonce: talk.openPlan ? talk.selectionNonce : 0,
    composerNonce: talk.openComposer ? talk.selectionNonce : 0,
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
  /** 창을 가진 쪽의 답보다 먼저 서버를 옮긴다. 앞 서버의 제독을 부른 요청은 새 서버로 가져가지 않는다. */
  moveServer(connectionId: string): void;
  update(patch: Partial<Extra>): void;
  /** 화면에 이미 옮겨 그린 값을 적어만 둔다. 구독자에게 알리지 않고, 다음에 그릴 때 읽힌다. */
  note(patch: Partial<Extra>): void;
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
  // 창을 가진 쪽이 보낸 값은 내용이 같아도 매번 새 객체다. 그대로 넘기면 대화 전체가 다시 그려진다.
  const settle = (next: AdmiralTalk): boolean => {
    const reused = reuseEqual(talk, next);
    if (reused === talk) return false;
    talk = reused;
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
    moveServer(connectionId) {
      const moved = settle(stepAdmiralTalk(talk, { type: "server" }));
      if (!moved && rest.connectionId === connectionId) return;
      rest = { ...rest, connectionId };
      emit();
    },
    update(patch) {
      const next = reuseEqual(rest, { ...rest, ...patch });
      if (next === rest) return;
      rest = next;
      emit();
    },
    note(patch) {
      rest = { ...rest, ...patch };
      snapshot = { ...talk, ...rest };
    },
  };
}
