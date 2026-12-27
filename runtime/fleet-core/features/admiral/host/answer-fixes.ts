import type { AdmiralAnswerFix } from "@fleet-console/protocol/features/admiral/shared/contracts";

/**
 * 합친 답의 끝에 제독이 적는 바로잡은 말. 한 줄에 하나씩, 표지 뒤에 JSON을 둔다.
 * 서버가 떼어 따로 저장하므로 취소선 같은 꾸밈으로 본문에 섞이지 않는다.
 */
export const FIX_MARK = "@@fix";
const MAX_FIXES = 5;
const MAX_FIX_TEXT = 400;
const FIX_LINE = /^[ \t]*@@fix[ \t]*(.*)$/u;

const words = (value: unknown): string => typeof value === "string" ? value.trim().slice(0, MAX_FIX_TEXT) : "";

export function parseAnswer(raw: string): { readonly text: string; readonly fixes: readonly AdmiralAnswerFix[] } {
  const fixes: AdmiralAnswerFix[] = [];
  const kept = raw.split("\n").filter((line) => {
    const mark = FIX_LINE.exec(line);
    if (!mark) return true;
    try {
      const row = JSON.parse(mark[1]!) as { before?: unknown; after?: unknown };
      const before = words(row.before);
      const after = words(row.after);
      if (before && after && before !== after && fixes.length < MAX_FIXES) fixes.push({ before, after });
    } catch { /* 형식이 깨진 줄은 사람에게 보이지 않는다. */ }
    return false;
  });
  return { text: kept.join("\n").trim(), fixes };
}

/** 쓰는 동안 보여 줄 만큼. 표지가 되고 있는 마지막 줄은 아직 내보내지 않는다. */
export function visibleAnswer(raw: string): string {
  const lines = raw.split("\n");
  const last = lines.pop()!;
  const kept = lines.filter((line) => !FIX_LINE.test(line));
  const head = last.trimStart();
  const holding = head.startsWith(FIX_MARK) || FIX_MARK.startsWith(head);
  // 줄바꿈도 다음 줄이 표지인지 안 뒤에 내보낸다.
  return holding ? kept.join("\n").trimEnd() : [...kept, last].join("\n");
}
