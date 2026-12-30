import { stripMarkdownToPlainText } from "../../execution/client/agent/chat/group/commander-flow-virtual.js";
import { formatAdmiralAttentionReason, type AdmiralLanguage } from "./i18n.js";

/** 말풍선과 퀵 입력은 카드와 도표가 들어갈 자리에 채팅으로 가는 단추를 둔다. */
export function admiralReplyBody(text: string): string {
  return text.replace(/```(?:openui|mermaid)[\s\S]*?(?:```|$)/gu, "\n").trim();
}

const plainLines = (plain: string, at: RegExp): string[] => plain
  .split(at)
  .filter((line) => !/^[\s|:*_=-]*$/u.test(line))
  .map((line) => line
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?/iu, "")
    .replace(/^\s*\||\|\s*$/gu, "")
    .replace(/\s*\|\s*/gu, " · ")
    .trim())
  .filter(Boolean);

/** `text`는 화면 읽기 이름과 읽는 시간에 쓰는 평문이다. 보이는 글은 원문을 마크다운으로 그린다. */
export function admiralReplyText(reply: string) {
  const body = admiralReplyBody(reply);
  return { text: plainLines(stripMarkdownToPlainText(body), /\n/u).join("\n"), hasCard: body !== reply.trim() };
}

/** 결과나 사유를 표지 없는 평문 줄로 나눈다. 마크다운 표지·링크 주소·카드 원문은 보이지 않는다. */
export function admiralSummaryLines(text: string | null | undefined, language: AdmiralLanguage): string[] {
  const body = admiralReplyBody(text ?? "");
  return plainLines(stripMarkdownToPlainText(formatAdmiralAttentionReason(body, language) ?? ""), /\n| · /u);
}

/** 위임의 결과나 사유를 한 줄 자리에 놓을 평문으로 만든다. */
export function admiralSummaryLine(text: string | null | undefined, language: AdmiralLanguage): string {
  return admiralSummaryLines(text, language).join(" · ");
}

/** 문장 뒤에 따로 선 링크. 요약에서는 누를 수 없어 글자만 남으면 앞 문장에 섞인다. */
const TRAILING_LINK_RE = /(^|[.!?…]\s+)\[[^\]]+\]\([^)]*\)(?:\s*\([^)]*\))?\s*$/u;

/**
 * 제독이 글을 쓰지 못해 서버가 대신 적은 보고(core `admiral/host/reports.ts`의 `plainReport`)의 첫 줄, `이름 · 상태`.
 * 보고 언어는 서버 설정을 따르므로 두 언어를 함께 본다.
 */
const FALLBACK_HEAD_RE = /^\s*\S.* · (?:대기|진행 중|완료|확인 필요|실패|취소|멈춤|보관|Queued|In progress|Completed|Needs input|Failed|Cancelled|Stopped|Archived)\s*(?:\n|$)/u;

/**
 * 보고 본문에서 표·제목·따로 선 링크를 뺀 줄. 전문은 채팅에서만 본다.
 * 서버가 대신 적은 보고는 위임 기록을 늘어놓은 것이라 비운다. 부르는 쪽이 그 기록을 직접 쓴다.
 */
export function admiralReportLines(text: string | null | undefined, language: AdmiralLanguage): string[] {
  if (!text || FALLBACK_HEAD_RE.test(text)) return [];
  const prose = admiralReplyBody(text)
    .split("\n")
    .filter((line) => !/^\s*(?:\||#{1,6}\s|[-*_=]{3,}\s*$|\*\*[^*]+\*\*\s*:?\s*$)/u.test(line))
    .map((line) => line.replace(TRAILING_LINK_RE, "$1"))
    .join("\n");
  return admiralSummaryLines(prose, language);
}
