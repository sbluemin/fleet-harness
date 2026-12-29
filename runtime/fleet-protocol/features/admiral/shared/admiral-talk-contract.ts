import type { AdmiralTalk, AdmiralTalkEvent } from "./admiral-talk.js";

/**
 * 콘솔 안의 제독과 바탕화면 컴패니언이 함께 지키는 계약. 두 화면의 시험이 저마다의 연결부로 같은 순서를 겪고,
 * 걸음마다 여기 적힌 모습이 되는지 본다. 한쪽 연결부에만 규칙이 생기면 그쪽 시험이 깨진다.
 */
export interface AdmiralTalkContractStep {
  readonly does: AdmiralTalkEvent;
  readonly shows: AdmiralTalk["form"];
  /** 제독 곁에 남는 말. 없으면 아무것도 남지 않는다. */
  readonly words?: "sent" | "reply" | "passed";
  readonly ways?: true;
}

export interface AdmiralTalkContractCase {
  readonly name: string;
  readonly steps: readonly AdmiralTalkContractStep[];
}

const ask = { kind: "ask", id: "22222222-2222-4222-8222-222222222222:own" } as const;

export const ADMIRAL_TALK_CONTRACT: readonly AdmiralTalkContractCase[] = [
  {
    name: "누르면 퀵 입력이 열리고 다시 누르면 접힌다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "press" }, shows: "away" },
    ],
  },
  {
    name: "단축키는 퀵 입력, 채팅, 접기 순서로 간다",
    steps: [
      { does: { type: "summon" }, shows: "quick" },
      { does: { type: "summon" }, shows: "chat" },
      { does: { type: "summon" }, shows: "away" },
    ],
  },
  {
    name: "팝오버는 채팅을 열고, 열려 있으면 닫는다",
    steps: [
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "toggle-chat" }, shows: "away" },
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "toggle-chat" }, shows: "chat" },
    ],
  },
  {
    name: "퀵 입력에서 보내면 접히고, 답은 볼 때까지 곁에 남는다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "sent" }, shows: "away", words: "sent" },
      { does: { type: "replied" }, shows: "away", words: "reply" },
      { does: { type: "passed" }, shows: "away", words: "passed" },
      { does: { type: "words" }, shows: "quick", words: "reply" },
      { does: { type: "close" }, shows: "away" },
    ],
  },
  {
    name: "물어 둔 답은 말을 걸지 않아도 곁에 뜨고, 새로 보낸 말을 밀어내거나 채팅 위에 겹치지 않는다",
    steps: [
      { does: { type: "relayed" }, shows: "away", words: "reply" },
      { does: { type: "passed" }, shows: "away", words: "passed" },
      { does: { type: "relayed" }, shows: "away", words: "reply" },
      { does: { type: "sent" }, shows: "away", words: "sent" },
      { does: { type: "relayed" }, shows: "away", words: "sent" },
      { does: { type: "replied" }, shows: "away", words: "reply" },
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "relayed" }, shows: "chat" },
    ],
  },
  {
    name: "본 답은 지나간 뒤 표시를 남기지 않는다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "sent" }, shows: "away", words: "sent" },
      { does: { type: "replied" }, shows: "away", words: "reply" },
      { does: { type: "seen" }, shows: "away", words: "reply" },
      { does: { type: "passed" }, shows: "away" },
    ],
  },
  {
    name: "바깥을 누르면 퀵 입력만 접히고, 채팅과 기다리는 답은 남는다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "sent" }, shows: "away", words: "sent" },
      { does: { type: "press" }, shows: "quick", words: "sent" },
      { does: { type: "outside" }, shows: "away", words: "sent" },
      { does: { type: "press" }, shows: "quick", words: "sent" },
      { does: { type: "replied" }, shows: "quick", words: "reply" },
      { does: { type: "outside" }, shows: "away", words: "passed" },
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "outside" }, shows: "chat" },
      { does: { type: "close" }, shows: "away" },
    ],
  },
  {
    name: "채팅에서 보낸 말은 채팅에 남고, 기다리다 접으면 곁에서 답한다",
    steps: [
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "sent" }, shows: "chat", words: "sent" },
      { does: { type: "replied" }, shows: "chat" },
      { does: { type: "sent" }, shows: "chat", words: "sent" },
      { does: { type: "outside" }, shows: "chat", words: "sent" },
      { does: { type: "close" }, shows: "away", words: "sent" },
      { does: { type: "silent" }, shows: "away" },
    ],
  },
  {
    name: "소식은 퀵 입력에서, 채팅이 열려 있으면 채팅에서 본다",
    steps: [
      { does: { type: "pick", notice: ask }, shows: "quick" },
      { does: { type: "shown" }, shows: "quick" },
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "pick", notice: ask }, shows: "chat" },
      { does: { type: "close" }, shows: "away" },
    ],
  },
  {
    name: "플로우를 고르면 어디서든 채팅창으로 열리고, 닫으면 창이 접힌다",
    steps: [
      { does: { type: "flow" }, shows: "chat" },
      { does: { type: "close" }, shows: "away" },
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "flow" }, shows: "chat" },
      { does: { type: "toggle-chat" }, shows: "away" },
    ],
  },
  {
    name: "작전 입안은 그 자리에서 진행하고, 접었다 다시 잇는다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "sent" }, shows: "deck" },
      { does: { type: "outside" }, shows: "away" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "press" }, shows: "away" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "summon" }, shows: "away" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "close" }, shows: "away" },
    ],
  },
  {
    name: "입안 중에도 채팅과 소식은 저마다의 자리에서 본다",
    steps: [
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "toggle-chat" }, shows: "chat" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "pick", notice: ask }, shows: "quick" },
      { does: { type: "close" }, shows: "away" },
    ],
  },
  {
    name: "작전 입안을 고르면 퀵 입력에서 첫 줄을 받고, 개시하면 제독이 곁에서 알린다",
    steps: [
      { does: { type: "chat", mode: "plan" }, shows: "quick" },
      { does: { type: "planning", on: true }, shows: "deck" },
      { does: { type: "launched" }, shows: "away", words: "reply" },
      { does: { type: "seen" }, shows: "away", words: "reply" },
      { does: { type: "passed" }, shows: "away" },
    ],
  },
  {
    name: "답을 기다리는 중에 입안을 열었다 접어도 기다리던 답을 잃지 않는다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "sent" }, shows: "away", words: "sent" },
      { does: { type: "planning", on: true }, shows: "deck", words: "sent" },
      { does: { type: "press" }, shows: "away", words: "sent" },
      { does: { type: "replied" }, shows: "away", words: "reply" },
      { does: { type: "seen" }, shows: "away", words: "reply" },
      { does: { type: "passed" }, shows: "away" },
    ],
  },
  {
    name: "Esc는 팝오버, 퀵 입력의 순서로 하나씩 닫는다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "ways", on: true }, shows: "quick", ways: true },
      { does: { type: "close" }, shows: "quick" },
      { does: { type: "close" }, shows: "away" },
      { does: { type: "ways", on: true }, shows: "away", ways: true },
      { does: { type: "press" }, shows: "quick" },
    ],
  },
  {
    name: "콘솔 열기는 접고, 못 본 답은 남긴다",
    steps: [
      { does: { type: "press" }, shows: "quick" },
      { does: { type: "sent" }, shows: "away", words: "sent" },
      { does: { type: "press" }, shows: "quick", words: "sent" },
      { does: { type: "replied" }, shows: "quick", words: "reply" },
      { does: { type: "console" }, shows: "away", words: "passed" },
    ],
  },
];

/** 견줄 것만 남긴 모습. */
export function admiralTalkContractView(talk: AdmiralTalk): Omit<AdmiralTalkContractStep, "does"> {
  return {
    shows: talk.form,
    ...(talk.words ? { words: talk.words.phase } : {}),
    ...(talk.ways ? { ways: true } : {}),
  };
}
