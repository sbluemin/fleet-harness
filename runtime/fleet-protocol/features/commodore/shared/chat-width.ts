/**
 * 데스크톱 사령관 대화의 폭 — 대화 머리 글리프 하나가 이 순서로 돈다.
 *
 * - `full`: 가운데 칸을 채운다(기본).
 * - `narrow`: 760px(실제 CSS 열 상한 740px).
 *
 * 기기마다 따로 기억하는 표시 설정이다. 서버·브라우저가 같은 정제기를 써서 옛 저장값(`adaptive`)과 손상 값·부재를 같은 기본(`full`)으로 읽는다.
 */
export type CommodoreChatWidth = "full" | "narrow";

export const COMMODORE_CHAT_WIDTHS: readonly CommodoreChatWidth[] = ["full", "narrow"];

export function sanitizeCommodoreChatWidth(value: unknown): CommodoreChatWidth | undefined {
  return value === "full" || value === "narrow" ? value : undefined;
}

/** 글리프를 한 번 누르면 갈 다음 폭. */
export function nextCommodoreChatWidth(current: CommodoreChatWidth): CommodoreChatWidth {
  return COMMODORE_CHAT_WIDTHS[(COMMODORE_CHAT_WIDTHS.indexOf(current) + 1) % COMMODORE_CHAT_WIDTHS.length]!;
}
