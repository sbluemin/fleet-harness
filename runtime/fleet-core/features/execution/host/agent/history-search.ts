import type { AgentChatJournalEvent } from "./chat-events.js";

/** Search only person-facing lines. Never include thought, tool input/output or session metadata. */
export function searchHistory(objectiveId: string, entries: readonly AgentChatJournalEvent[], needle: string, mask: (text: string) => string) {
  const lines: { seq: number; at: number | undefined; text: string; person: boolean }[] = [];
  let continuing = false;
  for (const { seq, at, event } of entries) {
    const last = lines.at(-1);
    if (event.kind === "text" && continuing && last) {
      last.text += event.text;
      continue;
    }
    continuing = event.kind === "text";
    if (event.kind === "text") {
      if (event.text) lines.push({ seq, at, text: event.text, person: false });
      continue;
    }
    if (event.kind !== "dispatch" && event.kind !== "turn-inject") continue;
    // Match reduceConversationJournal: the sender already represents cross-session roster messages.
    const origin = event.by;
    if (origin?.kind === "objectiveRecord" && origin.roster && origin.objectiveId !== objectiveId) continue;
    const person = !origin || (origin.kind === "plugin" && !!origin.humanInput && origin.humanInput.author !== "commodore");
    if (event.text) lines.push({ seq, at, text: event.text, person });
  }
  // A miss should not pay for re-masking every line of a long display journal.
  const context = (index: number) => lines[index] ? mask(lines[index]!.text) : undefined;
  const hits = [];
  for (let i = lines.length - 1; i >= 0 && hits.length < 4; i--) {
    const candidate = lines[i]!;
    if (!candidate.text.toLowerCase().includes(needle)) continue;
    const line = { ...candidate, text: mask(candidate.text) };
    const offset = line.text.toLowerCase().indexOf(needle);
    if (offset < 0) continue;
    hits.push({
      ...line, text: line.text.slice(Math.max(0, offset - 320), offset + needle.length + 480),
      previous: context(i - 1)?.slice(-320), next: context(i + 1)?.slice(0, 320),
    });
  }
  return hits;
}
