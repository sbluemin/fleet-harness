import type { AgentChatJournalEvent } from "./chat-events.js";

/** Search only person-facing lines. Never include thought, tool input/output or session metadata. */
export function searchHistory(entries: readonly AgentChatJournalEvent[], needle: string, mask: (text: string) => string) {
  const lines: { seq: number; at: number | undefined; text: string; person: boolean }[] = [];
  let continuing = false;
  for (const { seq, at, event } of entries) {
    const last = lines.at(-1);
    if (event.kind === "text" && continuing && last) {
      last.text += event.text;
      continue;
    }
    continuing = event.kind === "text";
    const text = event.kind === "dispatch" || event.kind === "turn-inject" || event.kind === "text" ? event.text : undefined;
    if (text) lines.push({ seq, at, text, person: event.kind === "dispatch" || event.kind === "turn-inject" });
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
