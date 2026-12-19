import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { DecisionEvidence } from "../../execution/shared/conversation/types.js";

type Question = CommodoreAsk["questions"][number];

function uniqueOptions(question: Question) {
  const { options } = question;
  return options.every(({ label }) => label.trim())
    && new Set(options.map(({ id }) => id)).size === options.length
    && new Set(options.map(({ label }) => label.trim())).size === options.length;
}

// IDs are generated afresh for each ask. Require a bijection of all choices,
// including their descriptions, then put the answer in the current display order.
function remap(current: Question, previous: Question, ids: readonly string[]) {
  if (current.header !== previous.header || current.multiSelect !== previous.multiSelect
    || current.options.length !== previous.options.length || !uniqueOptions(previous)
    || !ids.length || (!current.multiSelect && ids.length !== 1) || new Set(ids).size !== ids.length) return;
  const selected: string[] = [];
  for (const option of current.options) {
    const old = previous.options.find((item) => item.label === option.label && item.description === option.description);
    if (!old) return;
    if (ids.includes(old.id)) selected.push(option.id);
  }
  return selected.length === ids.length ? selected : undefined;
}

export function askEvidence(ask: CommodoreAsk, question: Question, history: readonly CommodoreAsk[]): DecisionEvidence | undefined {
  if (question.previousAskId === null || !ask.objectiveId || ask.settled || !question.text.trim() || !uniqueOptions(question)
    || ask.questions.filter((q) => q.text === question.text).length !== 1) return;
  // Even a cited source cannot override conflicting human answers elsewhere.
  let cited: DecisionEvidence | undefined;
  let evidence: DecisionEvidence | undefined;
  for (const old of history) {
    const { settled } = old;
    if (old.id === ask.id || old.objectiveId !== ask.objectiveId
      || settled?.by !== "human" || settled.outcome !== "answered") continue;
    const matches = old.questions.filter((q) => q.text === question.text);
    if (!matches.length) continue;
    const previous = matches[0]!;
    const answers = settled.answers?.filter((answer) => answer.questionId === previous.id);
    if (matches.length !== 1 || !(old.at <= settled.at && settled.at < ask.at)
      || old.questions.filter((q) => q.id === previous.id).length !== 1
      || answers?.length !== 1 || answers[0]!.text.trim()) return;
    const selected = remap(question, previous, answers[0]!.selectedOptionIds);
    if (!selected || (evidence && (selected.length !== evidence.selected.length
      || selected.some((id, index) => evidence!.selected[index] !== id)))) return;
    const source = { selected, at: settled.at, reason: old.reason };
    if (old.id === question.previousAskId) cited = source;
    if (!evidence || evidence.at < settled.at) evidence = source;
  }
  return question.previousAskId === undefined ? evidence : cited;
}
