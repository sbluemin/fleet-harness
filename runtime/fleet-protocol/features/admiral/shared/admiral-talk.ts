/**
 * 제독에게 말을 거는 자리의 상태와 규칙. 콘솔 안의 제독과 바탕화면 컴패니언이 이것 하나를 함께 쓴다.
 * 화면은 일어난 일만 알리고, 무엇이 열리고 닫히는지는 여기서만 정한다.
 */

/** `deck`은 작전 입안이다. 채팅으로 넘어가지 않고 제독이 선 자리에서 진행한다. */
export type AdmiralTalkForm = "away" | "quick" | "chat" | "deck";

/** 제독 위에서 고른 소식. id는 승인 요청·맡기기, `맡은 곳:질문`, 목표나 위임을 가리킨다. */
export interface AdmiralTalkNotice {
  readonly kind: "approval" | "ask" | "review";
  readonly id: string;
}

/** 제독 곁에 남는 말. 답을 기다리는 말, 온 답, 보지 못한 채 지나가 표시만 남은 답이다. */
export interface AdmiralTalkWords {
  readonly phase: "sent" | "reply" | "passed";
  readonly seen: boolean;
}

export interface AdmiralTalk {
  readonly form: AdmiralTalkForm;
  /** 제독에게서 두 갈래 팝오버가 펴져 있다. */
  readonly ways: boolean;
  readonly words: AdmiralTalkWords | null;
  /** 아직 보여 주지 않은 소식. */
  readonly notice: AdmiralTalkNotice | null;
  /** 답을 기다리는 첫 질문으로 바로 간다. */
  readonly openAsk: boolean;
  /** 작전 입안을 고른 채 연다. */
  readonly openPlan: boolean;
  /** 플로우를 고른 채 연다. */
  readonly openFlow: boolean;
  /** 바로 말을 걸려고 열었다. 소식이나 입안을 골랐으면 거짓이다. */
  readonly openComposer: boolean;
  /** 고를 때마다 는다. 같은 것을 다시 골라도 화면이 다시 옮겨 간다. */
  readonly selectionNonce: number;
}

export type AdmiralTalkEvent =
  /** 제독을 눌렀다. */
  | { readonly type: "press" }
  /** 단축키를 눌렀다. */
  | { readonly type: "summon" }
  /** 메뉴, 링크, 알림이 채팅을 골랐다. */
  | { readonly type: "chat"; readonly openAsk?: boolean; readonly mode?: "chat" | "ask" | "plan"; readonly notice?: AdmiralTalkNotice }
  /** 갈래나 링크가 플로우를 골랐다. 플로우는 채팅창 안에 선다. */
  | { readonly type: "flow" }
  /** 팝오버의 채팅 열기·닫기. */
  | { readonly type: "toggle-chat" }
  /** 팝오버가 펴지거나 접혔다. */
  | { readonly type: "ways"; readonly on: boolean }
  /** 배지, 목록, 끝난 일에서 하나를 골랐다. */
  | { readonly type: "pick"; readonly notice: AdmiralTalkNotice }
  /** 고른 소식을 보여 줬다. */
  | { readonly type: "shown" }
  /** 제독 곁의 말을 눌렀다. */
  | { readonly type: "words" }
  /** 콘솔 열기를 골랐다. */
  | { readonly type: "console" }
  /** 바깥을 누르면 퀵 입력만 접는다. */
  | { readonly type: "outside" }
  /** Esc나 닫기 단추. 열린 것부터 하나씩 물러난다. */
  | { readonly type: "close" }
  /** 다른 서버의 제독으로 바뀌었다. */
  | { readonly type: "server" }
  | { readonly type: "sent" }
  | { readonly type: "replied" }
  /** 물어 둔 사령관의 답이 와서 제독이 합친 답을 남겼다. 사람이 방금 말한 것이 아니어도 온다. */
  | { readonly type: "relayed" }
  /** 답을 멈췄거나 답 없이 끝났다. */
  | { readonly type: "silent" }
  | { readonly type: "seen" }
  /** 답이 떠 있을 만큼 떠 있었다. */
  | { readonly type: "passed" }
  /** 작전 입안을 시작하거나 잇는다. 끄면 접는다. 입안은 서버에 남아 다시 켜면 그대로 이어진다. */
  | { readonly type: "planning"; readonly on: boolean }
  /** 작전을 개시했다. 갑판이 걷히고 제독이 한마디로 알린다. */
  | { readonly type: "launched" };

export const ADMIRAL_TALK_AWAY: AdmiralTalk = {
  form: "away",
  ways: false,
  words: null,
  notice: null,
  openAsk: false,
  openPlan: false,
  openFlow: false,
  openComposer: false,
  selectionNonce: 0,
};

type Selection = Partial<Pick<AdmiralTalk, "notice" | "openAsk" | "openPlan" | "openFlow" | "openComposer">>;

function open(talk: AdmiralTalk, form: "quick" | "chat" | "deck", selection: Selection): AdmiralTalk {
  return {
    ...talk,
    form,
    ways: false,
    notice: null,
    openAsk: false,
    openPlan: false,
    openFlow: false,
    openComposer: false,
    ...selection,
    selectionNonce: talk.selectionNonce + 1,
    // 채팅에는 나눈 말이 모두 있다. 갑판에 선 제독 곁에는 다른 말을 두지 않는다.
    words: form !== "quick" && talk.words?.phase !== "sent" ? null : talk.words,
  };
}

/** `kept`이면 아직 보지 못한 답을 표시로 남긴다. */
function close(talk: AdmiralTalk, kept: boolean): AdmiralTalk {
  if (talk.form === "away") return talk;
  const { words } = talk;
  return {
    ...talk,
    form: "away",
    ways: false,
    notice: null,
    openAsk: false,
    openPlan: false,
    openFlow: false,
    openComposer: false,
    words: words === null || words.phase === "sent" ? words : kept && !words.seen ? { phase: "passed", seen: false } : null,
  };
}

export function stepAdmiralTalk(talk: AdmiralTalk, event: AdmiralTalkEvent): AdmiralTalk {
  switch (event.type) {
    case "press":
      return talk.form === "away" ? open(talk, "quick", { openComposer: true }) : close(talk, false);
    case "summon":
      if (talk.form === "away") return open(talk, "quick", { openComposer: true });
      return talk.form === "quick" ? open(talk, "chat", { openComposer: true }) : close(talk, false);
    case "chat": {
      // 하던 입안이 있으면 화면이 갑판으로 잇고, 없으면 첫 줄을 퀵 입력에서 받는다.
      if (event.mode === "plan") return talk.form === "deck" ? talk : open(talk, "quick", { openPlan: true });
      if (event.notice) return open(talk, "chat", { notice: event.notice });
      return open(talk, "chat", {
        openAsk: event.openAsk === true || event.mode === "ask",
        openComposer: event.mode === undefined,
      });
    }
    case "flow":
      return open(talk, "chat", { openFlow: true });
    case "toggle-chat":
      return talk.form === "chat" ? close(talk, false) : open(talk, "chat", { openComposer: true });
    case "pick":
      return open(talk, talk.form === "chat" ? "chat" : "quick", { notice: event.notice });
    case "shown":
      return talk.notice ? { ...talk, notice: null } : talk;
    case "words": {
      if (talk.form !== "away" || !talk.words) return talk;
      const { phase } = talk.words;
      return { ...open(talk, "quick", { openComposer: true }), words: { phase: phase === "passed" ? "reply" : phase, seen: phase !== "sent" } };
    }
    case "console":
      return close(talk, true);
    case "outside":
      return talk.form === "quick" || talk.form === "deck" ? close(talk, true) : talk;
    case "ways":
      return talk.ways === event.on ? talk : { ...talk, ways: event.on };
    case "close":
      return talk.ways ? { ...talk, ways: false } : close(talk, false);
    case "server":
      // 입안은 서버마다 따로다. 다른 서버의 갑판을 이어 보이지 않는다.
      return { ...(talk.form === "deck" ? close(talk, false) : talk), notice: null, openAsk: false, openPlan: false, openFlow: false, openComposer: false, words: null };
    case "sent": {
      if (talk.form === "deck") return talk;
      const waiting: AdmiralTalk = { ...talk, words: { phase: "sent", seen: false } };
      return talk.form === "quick" ? close(waiting, false) : waiting;
    }
    case "replied":
      if (talk.words?.phase !== "sent") return talk;
      return { ...talk, words: talk.form === "chat" || talk.form === "deck" ? null : { phase: "reply", seen: false } };
    case "relayed":
      // 채팅과 갑판에서는 제자리에서 보인다. 새로 보낸 말의 답을 기다리는 동안에는 그 자리를 빼앗지 않는다.
      return talk.form === "chat" || talk.form === "deck" || talk.words?.phase === "sent" ? talk : { ...talk, words: { phase: "reply", seen: false } };
    case "silent":
      return talk.words?.phase === "sent" ? { ...talk, words: null } : talk;
    case "seen":
      return talk.words?.phase === "reply" && !talk.words.seen ? { ...talk, words: { phase: "reply", seen: true } } : talk;
    case "passed":
      if (talk.words?.phase !== "reply" || talk.form !== "away") return talk;
      return { ...talk, words: talk.words.seen ? null : { phase: "passed", seen: false } };
    case "planning":
      if (event.on) return talk.form === "deck" ? talk : open(talk, "deck", { openComposer: true });
      return talk.form === "deck" ? close(talk, false) : talk;
    case "launched":
      return talk.form === "deck" ? { ...close(talk, false), words: { phase: "reply", seen: false } } : talk;
  }
}

/** 보고 있던 것과 다른 서버의 제독에게서 일어난 일. 열려 있던 자리는 접지 않고 그 서버로 옮겨 간다. */
export function stepAdmiralTalkElsewhere(talk: AdmiralTalk, event: AdmiralTalkEvent): AdmiralTalk {
  const moved = stepAdmiralTalk(talk, { type: "server" });
  const reopens = event.type === "press" || event.type === "summon" || event.type === "toggle-chat";
  return moved.form !== "away" && reopens ? open(moved, moved.form, { openComposer: true }) : stepAdmiralTalk(moved, event);
}

/** 접히면서 쓰던 곳으로 초점을 돌려줄 것인가. 바깥을 눌렀거나 콘솔을 열었으면 사람이 이미 다른 곳을 골랐다. */
export function admiralTalkReturnsFocus(event: AdmiralTalkEvent): boolean {
  return event.type !== "outside" && event.type !== "console";
}

const PLAIN_EVENTS: ReadonlySet<string> = new Set([
  "press", "summon", "flow", "toggle-chat", "shown", "words", "console", "outside", "close", "server", "sent", "replied", "relayed", "silent", "seen", "passed", "launched",
]);
const NOTICE_ID = /^[\w:.-]{1,200}$/u;

export function readAdmiralTalkNotice(raw: unknown): AdmiralTalkNotice | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { kind, id } = raw as Record<string, unknown>;
  if (kind !== "approval" && kind !== "ask" && kind !== "review") return null;
  return typeof id === "string" && NOTICE_ID.test(id) ? { kind, id } : null;
}

/** 다른 문서에서 온 값이 아는 일인지 확인한다. 모르는 값이면 `null`이다. */
export function readAdmiralTalkEvent(raw: unknown): AdmiralTalkEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { type, notice: rawNotice, mode, openAsk, on } = raw as Record<string, unknown>;
  if (typeof type !== "string") return null;
  if (PLAIN_EVENTS.has(type)) return { type } as AdmiralTalkEvent;
  if (type === "planning" || type === "ways") return typeof on === "boolean" ? { type, on } : null;
  const notice = rawNotice === undefined ? undefined : readAdmiralTalkNotice(rawNotice);
  if (notice === null) return null;
  if (type === "pick") return notice ? { type, notice } : null;
  if (type !== "chat") return null;
  if (mode !== undefined && mode !== "chat" && mode !== "ask" && mode !== "plan") return null;
  if (openAsk !== undefined && typeof openAsk !== "boolean") return null;
  return {
    type,
    ...(mode !== undefined ? { mode } : {}),
    ...(openAsk !== undefined ? { openAsk } : {}),
    ...(notice ? { notice } : {}),
  };
}

const count = (value: unknown): number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** 다른 문서에서 온 상태를 읽는다. 모르는 값은 접힌 것으로 본다. */
export function readAdmiralTalk(raw: unknown): AdmiralTalk {
  if (typeof raw !== "object" || raw === null) return ADMIRAL_TALK_AWAY;
  const value = raw as Record<string, unknown>;
  const words = typeof value.words === "object" && value.words !== null ? value.words as Record<string, unknown> : null;
  const phase = words?.phase;
  const form = value.form === "quick" || value.form === "chat" || value.form === "deck" ? value.form : "away";
  return {
    form,
    ways: value.ways === true,
    words: phase === "sent" || phase === "reply" || phase === "passed" ? { phase, seen: words?.seen === true } : null,
    notice: readAdmiralTalkNotice(value.notice),
    openAsk: value.openAsk === true,
    openPlan: value.openPlan === true,
    openFlow: value.openFlow === true,
    openComposer: value.openComposer === true,
    selectionNonce: count(value.selectionNonce),
  };
}
