import { highlightIndices } from "../../../../core/client/src/integration/highlight-indices.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import type { CommandBoardOpenAsk } from "./command-board-data.js";

export function cardSearchText(title: string, note: string, owner: string) {
  return `${title} ${note} ${owner}`;
}

// Match the board's literal, lower-cased query, including spaces. Keep indices
// in the original string even when lowercasing expands a character (e.g. İ).
function matchIndices(text: string, query: string) {
  const indices: number[] = [];
  if (!query) return indices;
  const lower = text.toLowerCase();
  let start = lower.indexOf(query);
  if (start < 0) return indices;
  if (lower.length !== text.length) {
    let offset = 0;
    for (let i = 0; i < text.length; i++) {
      const end = offset + text[i]!.toLowerCase().length;
      if (end > start) indices.push(i);
      offset = end;
      if (offset >= start + query.length) {
        start = lower.indexOf(query, offset);
        if (start < 0) break;
      }
    }
    return indices;
  }
  while (start >= 0) {
    for (let i = start; i < start + query.length; i++) indices.push(i);
    start = lower.indexOf(query, start + query.length);
  }
  return indices;
}

export function boardMatch(text: string, query: string) {
  if (!query) return text;
  const indices = matchIndices(text, query);
  return indices.length ? <span className="search-match-text command-board-match-text">{highlightIndices(text, indices)}</span> : text;
}

function excerpt(label: string, text: string, query: string) {
  const indices = matchIndices(text, query);
  const first = indices[0];
  if (first === undefined) return null;
  // Leave room for the match even in a narrow column. Let CSS trim the tail.
  const prefix = Array.from(text.slice(Math.max(0, first - 8), first)).slice(-4).join("");
  const start = first - prefix.length;
  const tail = first + query.length;
  const end = tail + Array.from(text.slice(tail, tail + 96)).slice(0, 48).join("").length;
  const context = text.slice(start, end);
  return (
    <div className="command-board-match-context search-match-text">
      {label} · {start > 0 ? "…" : null}
      {highlightIndices(context, indices.filter((i) => i < end).map((i) => i - start))}
      {end < text.length ? "…" : null}
    </div>
  );
}

export function CardMatchContext({ title, note, owner, hideOwner, query }: {
  readonly title: string;
  readonly note: string;
  readonly owner: string;
  readonly hideOwner: boolean;
  readonly query: string;
}) {
  const t = useT();
  if (title.toLowerCase().includes(query) || (!hideOwner && owner.toLowerCase().includes(query))) return null;
  // The existing filter also accepts a phrase spanning adjacent fields.
  return excerpt(t("commandBoard.match.brief"), note, query)
    ?? (hideOwner ? excerpt(t("commandBoard.match.owner"), owner, query) : null)
    ?? excerpt(t("commandBoard.match.context"), cardSearchText(title, note, owner), query);
}

export function AskMatchContext({ ask, query }: { ask: CommandBoardOpenAsk; query: string }) {
  const t = useT();
  if ([ask.text, ask.commodoreName, ask.objectiveTitle].some((text) => text?.toLowerCase().includes(query))) return null;
  const question = ask.ask.questions.find(({ text }) => text.toLowerCase().includes(query));
  return excerpt(t("commandBoard.match.reason"), ask.reason, query)
    ?? (question ? excerpt(t("commandBoard.match.question"), question.text, query) : null);
}
