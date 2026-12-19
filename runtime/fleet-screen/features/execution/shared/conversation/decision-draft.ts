interface Answers {
  readonly picks: Readonly<Record<string, readonly string[]>>;
  readonly texts: Readonly<Record<string, string>>;
}

export type DecisionDraft = ReturnType<typeof createDecisionDraft>;

/** 한 요청의 미제출 답만 보관한다. 입력할 때 다른 대화나 보드를 다시 그리지 않는다. */
export function createDecisionDraft() {
  let answers: Answers = { picks: {}, texts: {} };
  const listeners = new Set<() => void>();
  return {
    read: () => answers,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(change: (current: Answers) => Answers, _source?: "fill") {
      answers = change(answers);
      for (const listener of listeners) listener();
    },
  };
}
