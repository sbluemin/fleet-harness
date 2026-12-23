import { stripMarkdownToPlainText } from "../../execution/client/agent/chat/group/commander-flow-virtual.js";
import { formatAdmiralAttentionReason, type AdmiralLanguage } from "./i18n.js";

/** 위임의 결과나 사유를 한 줄 자리에 놓을 평문으로 만든다. 마크다운 표지·링크 주소·카드 원문은 보이지 않는다. */
export function admiralSummaryLine(text: string | null | undefined, language: AdmiralLanguage): string {
  const body = text?.replace(/```openui[\s\S]*?(?:```|$)/gu, "\n");
  return stripMarkdownToPlainText(formatAdmiralAttentionReason(body, language) ?? "")
    .split("\n")
    .filter((line) => !/^[\s|:*_=-]*$/u.test(line))
    .map((line) => line
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?/iu, "")
      .replace(/^\s*\||\|\s*$/gu, "")
      .replace(/\s*\|\s*/gu, " · ")
      .trim())
    .filter(Boolean)
    .join(" · ");
}
