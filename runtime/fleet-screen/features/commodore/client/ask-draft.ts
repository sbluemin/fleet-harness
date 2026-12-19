import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { MAX_DECISION_ANSWER_INPUT } from "@fleet-console/protocol/features/commodore/shared/contracts/questions";
import { createDecisionDraft, type DecisionDraft } from "../../execution/shared/conversation/decision-draft.js";

interface Edit {
  readonly id: string;
  readonly picks: readonly string[];
  readonly text: string;
  readonly fill: boolean;
  readonly time: number;
  readonly writer: string;
}

// A late join can race a click. Explicit edits (even clearing a field) always
// win over fill. Order concurrent changes per question, never per whole form.
function newer(next: Edit, old: Edit | undefined) {
  if (!old) return true;
  if (next.fill !== old.fill) return old.fill;
  return next.time > old.time || (next.time === old.time && next.writer > old.writer);
}

export interface AskDraft extends DecisionDraft {
  dispose(ended?: boolean): void;
}

export function createAskDraft(connectionId: string | undefined, commodoreId: string, ask: CommodoreAsk): AskDraft {
  const draft = createDecisionDraft();
  const edits = new Map<string, Edit>();
  let channel: BroadcastChannel | undefined;
  let disposed = false;
  let writer = "";

  function dispose(ended = false) {
    if (disposed) return;
    disposed = true;
    if (ended) channel?.postMessage("ended");
    channel?.close();
    edits.clear();
    draft.update(() => ({ picks: {}, texts: {} }));
  }

  function receive({ data }: MessageEvent<"join" | "ended" | Edit[]>) {
    if (data === "ended") return dispose();
    if (disposed) return;
    if (data === "join") {
      if (edits.size) channel?.postMessage([...edits.values()]);
      return;
    }
    if (!Array.isArray(data)) return;
    const current = draft.read();
    const picks = { ...current.picks };
    const texts = { ...current.texts };
    let changed = false;
    for (const edit of data) {
      const question = ask.questions.find((q) => q.id === edit?.id);
      if (!question || typeof edit.fill !== "boolean" || !Number.isSafeInteger(edit.time)
        || typeof edit.writer !== "string" || typeof edit.text !== "string" || edit.text.length > MAX_DECISION_ANSWER_INPUT
        || !Array.isArray(edit.picks) || (!question.multiSelect && edit.picks.length > 1)
        || new Set(edit.picks).size !== edit.picks.length
        || !edit.picks.every((id: string) => question.options.some((option) => option.id === id))
        || !newer(edit, edits.get(edit.id))) continue;
      edits.set(edit.id, edit);
      picks[edit.id] = edit.picks;
      texts[edit.id] = edit.text;
      changed = true;
    }
    if (changed) draft.update(() => ({ picks, texts }));
  }

  return {
    read: draft.read,
    subscribe(listener) {
      // Start only after mount. Keep answering joins while the card is folded,
      // until the owning connection drops this ask.
      if (!disposed && !channel && connectionId && typeof window !== "undefined" && typeof window.BroadcastChannel === "function") {
        writer = crypto.getRandomValues(new Uint32Array(4)).join("-");
        channel = new window.BroadcastChannel(JSON.stringify(["fleet.ask.v1", connectionId, commodoreId, ask.objectiveId, ask.id, ask.at]));
        channel.onmessage = receive;
        channel.postMessage("join");
      }
      return draft.subscribe(listener);
    },
    update(change, source) {
      if (disposed) return;
      const before = draft.read();
      const after = change(before);
      const changes: Edit[] = [];
      for (const { id } of ask.questions) {
        if (before.picks[id] === after.picks[id] && before.texts[id] === after.texts[id]) continue;
        const edit = { id, picks: after.picks[id] ?? [], text: after.texts[id] ?? "", fill: source === "fill",
          time: Math.max(Date.now(), (edits.get(id)?.time ?? 0) + 1), writer };
        edits.set(id, edit);
        changes.push(edit);
      }
      if (changes.length) channel?.postMessage(changes);
      draft.update(() => after);
    },
    dispose,
  };
}
