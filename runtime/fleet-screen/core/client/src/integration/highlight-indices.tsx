import type { ReactNode } from "react";

export function highlightIndices(text: string, indices: readonly number[]): ReactNode {
  if (indices.length === 0) return text;
  const segments: ReactNode[] = [];
  let cursor = 0;
  let runStart = indices[0]!;
  let runEnd = runStart + 1;

  for (let index = 1; index <= indices.length; index += 1) {
    const matchedIndex = indices[index];
    if (matchedIndex === runEnd) {
      runEnd += 1;
      continue;
    }
    if (runStart > cursor) segments.push(text.slice(cursor, runStart));
    segments.push(<mark key={`${runStart}-${runEnd}`}>{text.slice(runStart, runEnd)}</mark>);
    cursor = runEnd;
    if (matchedIndex !== undefined) {
      runStart = matchedIndex;
      runEnd = matchedIndex + 1;
    }
  }
  if (cursor < text.length) segments.push(text.slice(cursor));
  return segments;
}
