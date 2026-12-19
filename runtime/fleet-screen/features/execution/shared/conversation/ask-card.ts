import type { GroupTimelineEntry } from "./types.js";

/** 기존 기록의 text는 그대로 두고 확인 질문 카드만 원문의 경계를 읽는다. */
export type AskCardEntry = Extract<GroupTimelineEntry, { kind: "board-action" }> & {
  readonly askBody?: {
    readonly reason: string;
    readonly questions: readonly { readonly question: string; readonly options: string }[];
  };
  readonly askAnswers?: readonly { readonly question: string; readonly answer: string }[];
};
